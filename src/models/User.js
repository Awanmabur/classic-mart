import mongoose from 'mongoose';
import { ROLES } from '../core/roles.js';

const { Schema } = mongoose;

const consentSchema = new Schema(
  {
    terms: { type: Boolean, required: true },
    privacy: { type: Boolean, required: true },
    marketing: { type: Boolean, default: false },
    recordedAt: { type: Date, required: true },
    policyVersion: { type: String, required: true, default: '2026-07' },
  },
  { _id: false },
);

const roleProfileSchema = new Schema(
  {
    publicName: { type: String, trim: true, maxlength: 100 },
    businessName: { type: String, trim: true, maxlength: 140 },
    focus: { type: String, trim: true, maxlength: 120 },
    location: { type: String, trim: true, maxlength: 180 },
    bio: { type: String, trim: true, maxlength: 1_000 },
    transport: { type: String, trim: true, maxlength: 80 },
    teamSize: { type: String, trim: true, maxlength: 30 },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    publicId: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, maxlength: 254 },
    emailNormalized: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      index: true,
      select: false,
    },
    phone: { type: String, required: true, trim: true, maxlength: 30 },
    phoneNormalized: {
      type: String,
      required: true,
      unique: true,
      index: true,
      select: false,
    },
    passwordHash: { type: String, required: true, select: false },
    role: {
      type: String,
      required: true,
      enum: ROLES,
      default: 'customer',
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'pending_deletion', 'deleted'],
      default: 'active',
      index: true,
    },
    emailVerifiedAt: Date,
    phoneVerifiedAt: Date,
    onboardingCompletedAt: Date,
    rewardReadRevision: { type: Number, min: 0, default: 0, select: false },
    // Server-controlled home/operational country. Never updated from the ordinary profile form.
    country: {
      type: String,
      uppercase: true,
      minlength: 2,
      maxlength: 2,
      default: 'UG',
      index: true,
    },
    // Customer-facing marketplace preference; safe for the account owner to change.
    shoppingCountry: {
      type: String,
      uppercase: true,
      minlength: 2,
      maxlength: 2,
      default: 'UG',
      index: true,
    },
    // Explicit platform jurisdiction grants. Hidden by default and mutated only by staff-access controls.
    operationalCountries: {
      type: [String],
      uppercase: true,
      default: undefined,
      select: false,
    },
    // Once set, platform privilege is authoritative in PlatformGrant. User.role/operationalCountries become compatibility mirrors only.
    platformAccessManagedAt: { type: Date, default: undefined, index: true },
    currency: { type: String, uppercase: true, default: 'UGX', maxlength: 3 },
    locale: { type: String, default: 'en-UG', maxlength: 15 },
    timeZone: { type: String, default: 'Africa/Kampala', maxlength: 64 },
    consents: { type: consentSchema, required: true },
    roleProfile: { type: roleProfileSchema, default: () => ({}) },
    preferences: {
      lowData: { type: Boolean, default: false },
      promoterMessages: { type: Boolean, default: true },
      financeDefaultCountry: { type: String, default: '', maxlength: 2 },
      financeReportingPeriod: { type: String, enum: ['30days', '7months', 'year'], default: '30days' },
      financeLandingPage: { type: String, default: 'finance-overview', maxlength: 80 },
      financePriorityAlerts: { type: Boolean, default: true },
      financeEscalationAlerts: { type: Boolean, default: true },
      financeWeeklyReport: { type: Boolean, default: false },
      moderationDefaultCountry: { type: String, default: '', maxlength: 2 },
      countryAdminDefaultCountry: { type: String, default: '', maxlength: 2 },
      countryAdminReportingPeriod: { type: String, enum: ['30days', '7months', 'year'], default: '30days' },
      countryAdminLandingPage: { type: String, default: 'admin-overview', maxlength: 80 },
      countryAdminDensity: { type: String, enum: ['comfortable', 'compact'], default: 'comfortable' },
      countryAdminIdleReminderMinutes: { type: Number, enum: [15, 30, 60], default: 30 },
      countryAdminHighRiskAlerts: { type: Boolean, default: true },
      countryAdminEscalationAlerts: { type: Boolean, default: true },
      moderationReportingPeriod: { type: String, enum: ['30days', '7months', 'year'], default: '30days' },
      moderationLandingPage: { type: String, default: 'moderator-overview', maxlength: 80 },
      moderationDensity: { type: String, enum: ['comfortable', 'compact'], default: 'comfortable' },
      moderationIdleReminderMinutes: { type: Number, enum: [15, 30, 60], default: 30 },
      moderationHighRiskAlerts: { type: Boolean, default: true },
      moderationEscalationAlerts: { type: Boolean, default: true },
      supportDefaultCountry: { type: String, default: '', maxlength: 2 },
      supportDefaultQueue: { type: String, enum: ['', 'general', 'orders', 'payments', 'delivery', 'returns', 'accounts', 'seller'], default: '' },
      supportReportingPeriod: { type: String, enum: ['30days', '7months', 'year'], default: '30days' },
      supportLandingPage: { type: String, default: 'support-overview', maxlength: 80 },
      supportDensity: { type: String, enum: ['comfortable', 'compact'], default: 'comfortable' },
      supportIdleReminderMinutes: { type: Number, enum: [15, 30, 60], default: 30 },
      supportPriorityAlerts: { type: Boolean, default: true },
      supportEscalationAlerts: { type: Boolean, default: true },
      supportWeeklyReport: { type: Boolean, default: false },
      notifications: {
        orders: { type: Boolean, default: true },
        wishlist: { type: Boolean, default: true },
        offers: { type: Boolean, default: false },
        club: { type: Boolean, default: true },
      },
    },
    security: {
      failedLoginCount: { type: Number, default: 0, min: 0 },
      lockedUntil: Date,
      passwordChangedAt: Date,
      tokenVersion: { type: Number, default: 0, min: 0 },
      mfaEnabled: { type: Boolean, default: false },
      mfaMethods: { type: [String], enum: ['totp', 'sms', 'passkey'], default: undefined },
      mfaPasskeyCount: { type: Number, default: 0, min: 0, max: 10 },
      mfaSmsPhoneHash: { type: String, select: false },
      mfaSmsEnrolledAt: Date,
      mfaSmsLastSentAt: { type: Date, select: false },
      mfaRecoveryStrong: { type: Boolean, default: undefined },
      mfaSecretEncrypted: { type: String, select: false },
      mfaPendingSecretEncrypted: { type: String, select: false },
      mfaRecoveryCodeHashes: { type: [String], default: undefined, select: false },
      mfaLastCounter: { type: Number, default: -1, min: -1, select: false },
      mfaEnrolledAt: Date,
      mfaRecoveryGeneratedAt: Date,
      lastLoginAt: Date,
      lastLoginIpHash: { type: String, select: false },
    },
  },
  {
    timestamps: true,
    optimisticConcurrency: true,
    toJSON: {
      transform(_document, result) {
        delete result._id;
        delete result.__v;
        delete result.emailNormalized;
        delete result.phoneNormalized;
        delete result.passwordHash;
        delete result.security?.lastLoginIpHash;
        for (const key of ['mfaSecretEncrypted', 'mfaPendingSecretEncrypted', 'mfaRecoveryCodeHashes', 'mfaLastCounter', 'mfaSmsPhoneHash', 'mfaSmsLastSentAt']) delete result.security?.[key];
        return result;
      },
    },
  },
);

userSchema.index({ country: 1, role: 1, status: 1 });
userSchema.index({ createdAt: -1, _id: -1 });
userSchema.index({ country: 1, createdAt: -1, _id: -1 });

export const User = mongoose.model('User', userSchema);
