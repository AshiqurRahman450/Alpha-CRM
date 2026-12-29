import { Schema, model, Document, Types } from 'mongoose';

export type ProjectStatus =
  | 'PAYMENT_RECEIVED'
  | 'SITE_MEASUREMENT'
  | 'DESIGN'
  | 'CUSTOMER_APPROVAL'
  | 'ENGINEERING'
  | 'MANUFACTURING'
  | 'PRODUCTION_IN_PROGRESS'
  | 'QUALITY_CHECK'
  | 'DISPATCH'
  | 'MATERIAL_DISPATCHED'
  | 'MATERIAL_IN_TRANSIT'
  | 'DELIVERY'
  | 'MATERIAL_DELIVERY'
  | 'INSTALLATION'
  | 'INSTALLATION_DONE_PAYMENT_PENDING'
  | 'TESTING'
  | 'COMPLETED'
  | 'ON_HOLD'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'ADVANCE_PAID' | 'PARTIAL_PAID' | 'FULLY_PAID';

export interface IProject extends Document {
  projectId: string; // e.g. ALP-001
  customerId: Types.ObjectId; // Ref to Customer
  customerCode: string; // denormalized for quick querying, e.g. CUST-001
  projectName: string; // e.g. Kumar Residence
  siteAddress: string;
  billingAddress?: string;
  shippingAddress?: string;
  googleMapsLink?: string;
  liftModel: string; // e.g. Alpha EV, Alpha Premier, Alpha Luxe
  liftType: string; // e.g. Home Lift, Villa Elevator, Glass Panoramic
  numberOfFloors?: string;
  shaftModel?: string;
  liftAmount: number;
  liftBaseAmount?: number;
  liftDiscountAmount?: number;
  shaftAmount: number;
  shaftBaseAmount?: number;
  shaftDiscountAmount?: number;
  gstRate?: number;
  orderValue: number; // total amount
  advancePercentage: number; // e.g. 30
  productionPaymentPercent?: number; // e.g. 40
  readinessNotificationPercent?: number; // e.g. 20
  dispatchMaterialsPercent?: number; // e.g. 5
  afterInstallationPercent?: number; // e.g. 5
  advanceAmount: number; // e.g. 255000
  totalPaid: number;
  balanceAmount: number;
  paymentStatus: PaymentStatus;
  orderDate: Date;
  expectedDeliveryDate?: Date;
  actualDeliveryDate?: Date;
  installationDate?: Date;
  projectStatus: ProjectStatus;
  assignedEmployee?: string;
  projectManager?: string;
  projectExecutive?: string;
  assignedTl?: string;
  assignedTlId?: Types.ObjectId;
  bdmId?: Types.ObjectId;
  bdmPhone?: string;
  notes?: string;
  drawingUrl?: string;
  drawingData?: string;
  drawingMimeType?: string;
  drawingOriginalName?: string;
  cabinDesignUrl?: string;
  cabinDesignMimeType?: string;
  cabinDesignOriginalName?: string;
  vrlLrNumber?: string;
  trackingNumber?: string;
  transportMode?: 'VRL' | 'INDIVIDUAL_VEHICLE';
  vehicleNumber?: string;
  transporterName?: string;
  transporterGstNumber?: string;
  transporterPanNumber?: string;

  // AMC / Warranty Fields (from approved quotation or manual entry at Handover Customers)
  amcWarranty?: string;
  motorWarranty?: string;
  manufacturingWarranty?: string;
  freeMaintenance?: string;
  amcStartDate?: Date;
  amcCompleteDate?: Date;
  amcSource?: 'QUOTATION' | 'MANUAL';
  quotationOfferNo?: string;

  // WhatsApp Automation Fields
  whatsappGroupId?: string;
  whatsappGroupName?: string;
  automationEnabled: boolean;
  updateFrequencyDays: number; // 10, 15, 20 or custom
  lastUpdateAt?: Date;
  nextUpdateAt?: Date;
  postponedUntil?: Date;
  pauseReason?: string;
  productionStage?: number; // 1 to 6: Stages 1-6 due, 7: All 6 stages completed
  escalationMatrixScheduledAt?: Date;
  escalationMatrixSent?: boolean;
  escalationMatrixSentAt?: Date;
  productionTimelineDays?: number; // Days from production payment to material delivery
  materialDeliveryTime?: string; // Exact "Time of Material Delivery" text from Quotation Page 5
  drawingApprovalReminderCount?: number; // 1 = Initial drawing sent, 2 = Day 3 reminder, 3 = Day 5...
  drawingApprovalReminderNextDueAt?: Date;
  drawingApprovalReminderLastSentAt?: Date;
  drawingApprovalReminderStopped?: boolean;
  productionPaymentReminderScheduledAt?: Date; // Scheduled 2 days after Drawing and cabin Approved
  productionPaymentReminderSent?: boolean;
  productionPaymentReminderSentAt?: Date;
  productionPaymentReminderCount?: number; // 1 = Day 1, 2 = Day 3, 3 = Day 5...
  productionPaymentReminderNextDueAt?: Date;
  productionPaymentReminderLastSentAt?: Date;
  productionPaymentReminderStopped?: boolean;

  readinessPaymentReminderCount?: number; // 1 = Day 1, 2 = Day 3, 3 = Day 5...
  readinessPaymentReminderNextDueAt?: Date;
  readinessPaymentReminderLastSentAt?: Date;
  readinessPaymentReminderStopped?: boolean;

  // Dedicated WATI WhatsApp Group Data Model
  whatsapp?: {
    provider: string; // 'WATI'
    groupId?: string;
    groupName?: string;
    inviteLink?: string;
    botPhoneNumber?: string;
    participants?: Array<{
      phoneNumber: string;
      name?: string;
      role?: string;
    }>;
    invitationStatus: 'NOT_INVITED' | 'PENDING' | 'SENT' | 'ACCEPTED' | 'FAILED';
    groupStatus: 'NOT_LINKED' | 'ACTIVE' | 'PAUSED' | 'FAILED' | 'DISCONNECTED' | 'AWAITING_OBA_APPROVAL';
    updatesEnabled: boolean;
    autoWelcomeEnabled?: boolean;
    welcomeMessageSent?: boolean;
    welcomeMessageSentAt?: Date;
    paused: boolean;
    intervalDays: number;
    nextUpdateAt?: Date;
    lastUpdateAt?: Date;
    createdAt?: Date;
    updatedAt?: Date;
  };

  stageDates?: Map<string, { scheduleDate?: Date | null; executedDate?: Date | null; scheduleTime?: string | null }>;

  installationStages?: IInstallationStage[];

  paymentRequest?: {
    status: 'NONE' | 'REQUESTED' | 'RECORDED';
    requestedAmount?: number;
    paymentType?: string;
    requestedBy?: string;
    requestedByPhone?: string;
    accountantPhone?: string;
    accountantName?: string;
    requestedAt?: Date;
    notes?: string;
  };

  createdAt: Date;
  updatedAt: Date;
}

export interface IInstallationStage {
  slNo: number; // 1 to 11
  stageKey: string;
  stageName: string;
  startDate: string; // YYYY-MM-DD
  completeDate: string; // YYYY-MM-DD
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'DELAYED';
  durationWorkingDays: number;
  delayReason?: 'HOLIDAY' | 'TECHNICAL_ISSUE' | null;
  delayNotes?: string;
  imageUrl?: string;
  images?: string[];
  approvalStatus?: 'NONE' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  submittedBy?: string;
  submittedByRole?: string;
  submittedAt?: Date;
  approvedBy?: string;
  approvedAt?: Date;
  rejectionReason?: string;
  whatsappSent?: boolean;
  whatsappSentAt?: Date;
  lastUpdatedBy?: string;
  lastUpdatedAt?: Date;
}

export const DEFAULT_INSTALLATION_STAGES: Array<{
  slNo: number;
  stageKey: string;
  stageName: string;
  defaultWorkingDays: number;
}> = [
  { slNo: 1, stageKey: 'SHAFT_READINESS', stageName: 'Shaft readiness,', defaultWorkingDays: 2 },
  { slNo: 2, stageKey: 'SITE_SURVEY', stageName: 'Site survey, shaft measurement', defaultWorkingDays: 1 },
  { slNo: 3, stageKey: 'BRACKETS_GUIDE_RAILS', stageName: 'Installation of brackets and guide rails Alingment', defaultWorkingDays: 2 },
  { slNo: 4, stageKey: 'MACHINE_CAR_CWT', stageName: 'Machine , Car and Cwt Frame Instalation', defaultWorkingDays: 1 },
  { slNo: 5, stageKey: 'BELT_STARTUP', stageName: 'Belt installation And Startup Prepration', defaultWorkingDays: 1 },
  { slNo: 6, stageKey: 'PLATFORM_ALIGNMENT', stageName: 'Platform Instalation and Alignment', defaultWorkingDays: 1 },
  { slNo: 7, stageKey: 'DOOR_FRAME', stageName: 'Door Frame Instalation', defaultWorkingDays: 1 },
  { slNo: 8, stageKey: 'CABIN_DOOR_ALIGNMENT', stageName: 'Cabin Installation  and Door Alignment', defaultWorkingDays: 1 },
  { slNo: 9, stageKey: 'SHAFT_GLASS_FIXING', stageName: 'Shaft Glass Fixing', defaultWorkingDays: 2 },
  { slNo: 10, stageKey: 'HIGH_SPEED_OPERATION', stageName: 'Preparing for high speed operation', defaultWorkingDays: 2 },
  { slNo: 11, stageKey: 'HANDOVER', stageName: 'HANDOVER', defaultWorkingDays: 1 },
];

const ProjectSchema = new Schema<IProject>(
  {
    projectId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: true,
    },
    customerCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    projectName: {
      type: String,
      required: true,
      trim: true,
    },
    siteAddress: {
      type: String,
      required: true,
      trim: true,
    },
    billingAddress: {
      type: String,
      trim: true,
    },
    shippingAddress: {
      type: String,
      trim: true,
    },
    googleMapsLink: {
      type: String,
      trim: true,
    },
    liftModel: {
      type: String,
      required: true,
      default: 'Hydraulic Home Series',
    },
    liftType: {
      type: String,
      required: true,
      default: 'Home Lift',
    },
    numberOfFloors: {
      type: String,
      trim: true,
      default: 'G+1',
    },
    shaftModel: {
      type: String,
      trim: true,
    },
    liftAmount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    liftBaseAmount: {
      type: Number,
      min: 0,
    },
    liftDiscountAmount: {
      type: Number,
      min: 0,
    },
    shaftAmount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    shaftBaseAmount: {
      type: Number,
      min: 0,
    },
    shaftDiscountAmount: {
      type: Number,
      min: 0,
    },
    gstRate: {
      type: Number,
      default: 18,
      min: 0,
    },
    orderValue: {
      type: Number,
      required: true,
      min: 0,
    },
    advancePercentage: {
      type: Number,
      default: 30,
      min: 0,
      max: 100,
    },
    productionPaymentPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    readinessNotificationPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    dispatchMaterialsPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    afterInstallationPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    advanceAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    totalPaid: {
      type: Number,
      default: 0,
      min: 0,
    },
    balanceAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    paymentStatus: {
      type: String,
      enum: ['PENDING', 'ADVANCE_PAID', 'PARTIAL_PAID', 'FULLY_PAID'],
      default: 'PENDING',
    },
    orderDate: {
      type: Date,
      default: Date.now,
    },
    expectedDeliveryDate: {
      type: Date,
      required: false,
      default: () => {
        const d = new Date();
        d.setDate(d.getDate() + 120);
        return d;
      },
    },
    actualDeliveryDate: {
      type: Date,
    },
    installationDate: {
      type: Date,
    },
    projectStatus: {
      type: String,
      trim: true,
      default: 'PAYMENT_RECEIVED',
    },
    assignedEmployee: {
      type: String,
      trim: true,
    },
    projectManager: {
      type: String,
      trim: true,
    },
    projectExecutive: {
      type: String,
      trim: true,
    },
    assignedTl: {
      type: String,
      trim: true,
      index: true,
    },
    assignedTlId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    },
    bdmId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    bdmPhone: {
      type: String,
      trim: true,
    },
    notes: {
      type: String,
    },
    drawingUrl: {
      type: String,
    },
    drawingData: {
      type: String,
      select: false,
    },
    drawingMimeType: {
      type: String,
    },
    drawingOriginalName: {
      type: String,
    },
    cabinDesignUrl: {
      type: String,
    },
    cabinDesignMimeType: {
      type: String,
    },
    cabinDesignOriginalName: {
      type: String,
    },
    vrlLrNumber: {
      type: String,
      trim: true,
    },
    trackingNumber: {
      type: String,
      trim: true,
    },
    transportMode: {
      type: String,
      enum: ['VRL', 'INDIVIDUAL_VEHICLE'],
      default: 'VRL',
    },
    vehicleNumber: {
      type: String,
      trim: true,
    },
    transporterName: {
      type: String,
      trim: true,
    },
    transporterGstNumber: {
      type: String,
      trim: true,
    },
    transporterPanNumber: {
      type: String,
      trim: true,
    },
    amcWarranty: {
      type: String,
      trim: true,
    },
    motorWarranty: {
      type: String,
      trim: true,
    },
    manufacturingWarranty: {
      type: String,
      trim: true,
    },
    freeMaintenance: {
      type: String,
      trim: true,
    },
    amcStartDate: {
      type: Date,
    },
    amcCompleteDate: {
      type: Date,
    },
    amcSource: {
      type: String,
      enum: ['QUOTATION', 'MANUAL'],
    },
    quotationOfferNo: {
      type: String,
      trim: true,
    },
    whatsappGroupId: {
      type: String,
      trim: true,
    },
    whatsappGroupName: {
      type: String,
      trim: true,
    },
    automationEnabled: {
      type: Boolean,
      default: true,
    },
    updateFrequencyDays: {
      type: Number,
      default: 20,
    },
    lastUpdateAt: {
      type: Date,
    },
    nextUpdateAt: {
      type: Date,
    },
    postponedUntil: {
      type: Date,
    },
    pauseReason: {
      type: String,
    },
    productionStage: {
      type: Number,
      default: 1,
    },
    whatsapp: {
      provider: { type: String, default: 'WATI' },
      groupId: { type: String, trim: true },
      groupName: { type: String, trim: true },
      inviteLink: { type: String, trim: true },
      botPhoneNumber: { type: String, trim: true, default: '+91 93848 20316' },
      participants: [
        {
          name: { type: String, trim: true },
          phoneNumber: { type: String, required: true, trim: true },
          role: { type: String, default: 'MEMBER' },
        },
      ],
      invitationStatus: {
        type: String,
        enum: ['NOT_INVITED', 'PENDING', 'SENT', 'ACCEPTED', 'FAILED'],
        default: 'NOT_INVITED',
      },
      groupStatus: {
        type: String,
        enum: ['NOT_LINKED', 'ACTIVE', 'PAUSED', 'FAILED', 'DISCONNECTED', 'AWAITING_OBA_APPROVAL'],
        default: 'NOT_LINKED',
      },
      updatesEnabled: { type: Boolean, default: false },
      autoWelcomeEnabled: { type: Boolean, default: true },
      welcomeMessageSent: { type: Boolean, default: false },
      welcomeMessageSentAt: { type: Date },
      paused: { type: Boolean, default: false },
      intervalDays: {
        type: Number,
        default: 15,
      },
      nextUpdateAt: { type: Date },
      lastUpdateAt: { type: Date },
      createdAt: { type: Date, default: Date.now },
      updatedAt: { type: Date, default: Date.now },
    },
    escalationMatrixScheduledAt: { type: Date },
    escalationMatrixSent: { type: Boolean, default: false },
    escalationMatrixSentAt: { type: Date },
    productionTimelineDays: { type: Number, default: 60 },
    materialDeliveryTime: { type: String, trim: true },
    drawingApprovalReminderCount: { type: Number, default: 0 },
    drawingApprovalReminderNextDueAt: { type: Date },
    drawingApprovalReminderLastSentAt: { type: Date },
    drawingApprovalReminderStopped: { type: Boolean, default: false },
    productionPaymentReminderScheduledAt: { type: Date },
    productionPaymentReminderSent: { type: Boolean, default: false },
    productionPaymentReminderSentAt: { type: Date },
    productionPaymentReminderCount: { type: Number, default: 0 },
    productionPaymentReminderNextDueAt: { type: Date },
    productionPaymentReminderLastSentAt: { type: Date },
    productionPaymentReminderStopped: { type: Boolean, default: false },
    readinessPaymentReminderCount: { type: Number, default: 0 },
    readinessPaymentReminderNextDueAt: { type: Date },
    readinessPaymentReminderLastSentAt: { type: Date },
    readinessPaymentReminderStopped: { type: Boolean, default: false },
    stageDates: {
      type: Map,
      of: new Schema(
        {
          scheduleDate: { type: Date, default: null },
          executedDate: { type: Date, default: null },
          scheduleTime: { type: String, default: null },
        },
        { _id: false }
      ),
      default: {},
    },
    installationStages: [
      {
        slNo: { type: Number, required: true },
        stageKey: { type: String, required: true },
        stageName: { type: String, required: true },
        startDate: { type: String, required: true },
        completeDate: { type: String, required: true },
        status: {
          type: String,
          enum: ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'DELAYED'],
          default: 'PENDING',
        },
        durationWorkingDays: { type: Number, default: 1 },
        delayReason: {
          type: String,
          enum: ['HOLIDAY', 'TECHNICAL_ISSUE', null],
          default: null,
        },
        delayNotes: { type: String, trim: true },
        imageUrl: { type: String },
        images: [{ type: String }],
        approvalStatus: {
          type: String,
          enum: ['NONE', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'],
          default: 'NONE',
        },
        submittedBy: { type: String, trim: true },
        submittedByRole: { type: String, trim: true },
        submittedAt: { type: Date },
        approvedBy: { type: String, trim: true },
        approvedAt: { type: Date },
        rejectionReason: { type: String, trim: true },
        whatsappSent: { type: Boolean, default: false },
        whatsappSentAt: { type: Date },
        lastUpdatedBy: { type: String, trim: true },
        lastUpdatedAt: { type: Date },
      },
    ],
    paymentRequest: {
      status: {
        type: String,
        enum: ['NONE', 'REQUESTED', 'RECORDED'],
        default: 'NONE',
      },
      requestedAmount: { type: Number },
      paymentType: { type: String, trim: true },
      requestedBy: { type: String, trim: true },
      requestedByPhone: { type: String, trim: true },
      accountantPhone: { type: String, trim: true },
      accountantName: { type: String, trim: true },
      requestedAt: { type: Date },
      notes: { type: String, trim: true },
    },
  },
  { timestamps: true }
);

// Two-way synchronization hook between legacy flat fields and whatsapp subdocument
ProjectSchema.pre('save', function (next) {
  if (this.vrlLrNumber && !this.trackingNumber) {
    this.trackingNumber = this.vrlLrNumber;
  } else if (this.trackingNumber && !this.vrlLrNumber) {
    this.vrlLrNumber = this.trackingNumber;
  }
  if (this.whatsapp) {
    if (this.whatsappGroupId && !this.whatsapp.groupId) {
      this.whatsapp.groupId = this.whatsappGroupId;
    }
    if (this.whatsappGroupName && !this.whatsapp.groupName) {
      this.whatsapp.groupName = this.whatsappGroupName;
    }
    if (this.automationEnabled !== undefined && (this.whatsapp.updatesEnabled === undefined || this.whatsapp.updatesEnabled === false)) {
      if (this.automationEnabled) {
        this.whatsapp.updatesEnabled = true;
        this.whatsapp.paused = false;
        this.whatsapp.groupStatus = 'ACTIVE';
      }
    }
    if (this.whatsapp.groupId) this.whatsappGroupId = this.whatsapp.groupId;
    if (this.whatsapp.groupName) this.whatsappGroupName = this.whatsapp.groupName;
    if (typeof this.whatsapp.updatesEnabled === 'boolean') {
      this.automationEnabled = this.whatsapp.updatesEnabled && !this.whatsapp.paused;
    }
    if (this.whatsapp.intervalDays) this.updateFrequencyDays = this.whatsapp.intervalDays;
    if (this.isModified('nextUpdateAt') && !this.isModified('whatsapp.nextUpdateAt')) {
      this.whatsapp.nextUpdateAt = this.nextUpdateAt;
    } else if (this.whatsapp.nextUpdateAt) {
      this.nextUpdateAt = this.whatsapp.nextUpdateAt;
    } else if (this.nextUpdateAt) {
      this.whatsapp.nextUpdateAt = this.nextUpdateAt;
    }
    if (this.isModified('lastUpdateAt') && !this.isModified('whatsapp.lastUpdateAt')) {
      this.whatsapp.lastUpdateAt = this.lastUpdateAt;
    } else if (this.whatsapp.lastUpdateAt) {
      this.lastUpdateAt = this.whatsapp.lastUpdateAt;
    } else if (this.lastUpdateAt) {
      this.whatsapp.lastUpdateAt = this.lastUpdateAt;
    }
    this.whatsapp.updatedAt = new Date();
  } else if (this.whatsappGroupId) {
    const days = [1, 10, 15, 20].includes(this.updateFrequencyDays)
      ? (this.updateFrequencyDays as 1 | 10 | 15 | 20)
      : 15;
    this.whatsapp = {
      provider: 'WATI',
      groupId: this.whatsappGroupId,
      groupName: this.whatsappGroupName,
      invitationStatus: 'PENDING',
      groupStatus: this.automationEnabled ? 'ACTIVE' : 'PAUSED',
      updatesEnabled: this.automationEnabled,
      paused: !this.automationEnabled,
      intervalDays: days,
      nextUpdateAt: this.nextUpdateAt,
      lastUpdateAt: this.lastUpdateAt,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }
  next();
});

// Indexes
ProjectSchema.index({ customerId: 1 });
ProjectSchema.index({ nextUpdateAt: 1 });
ProjectSchema.index({ projectStatus: 1 });
ProjectSchema.index({ paymentStatus: 1 });
ProjectSchema.index({ bdmId: 1 });
ProjectSchema.index({ createdAt: -1 });
ProjectSchema.index({ whatsappGroupId: 1 });
ProjectSchema.index({ 'whatsapp.groupId': 1 });
ProjectSchema.index({ 'whatsapp.updatesEnabled': 1, 'whatsapp.nextUpdateAt': 1 });
ProjectSchema.index({ automationEnabled: 1, nextUpdateAt: 1, projectStatus: 1 });
ProjectSchema.index({ 'paymentRequest.status': 1 });

export const Project = model<IProject>('Project', ProjectSchema);
