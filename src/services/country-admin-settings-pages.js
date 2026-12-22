import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { Device, Notification, ShippingZone, User } from '../models/index.js';
import { assertCountryAdminReadAccess, fenceCountryAdminAccess, countryAdminAccess, countryAdminPublicContext } from './country-admin-workspace-access.js';
import { writeAudit } from './audit.js';
import { pickupAgentsForAdmin } from './pickup-agents.js';
import { DASHBOARD_PAGES, defaultPageFor } from '../dashboard/registry.js';
import { COUNTRY_ADMIN_LIVE_ROUTES } from '../dashboard/country-admin-routes.js';

const version = z.union([z.number(),z.string().regex(/^\d+$/)]).pipe(z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));
function settingsInput(input,allowed) {
  if(!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('Provide valid account settings.',422,'COUNTRY_ADMIN_SETTINGS_INVALID');
  const permitted=new Set(['_csrf','section',...allowed]);
  if(Object.keys(input).some(key=>!permitted.has(key))) throw new AppError('This account field cannot be changed here.',422,'COUNTRY_ADMIN_SETTINGS_FIELD_FORBIDDEN');
  return Object.fromEntries(Object.entries(input).filter(([key])=>!['_csrf','section'].includes(key)));
}
function preferencesFor(actor) {
  const prefs = actor.preferences || {};
  return { defaultCountry: prefs.countryAdminDefaultCountry || '',
    reportingPeriod: prefs.countryAdminReportingPeriod || '30days', landingPage: COUNTRY_ADMIN_LIVE_ROUTES[prefs.countryAdminLandingPage] ? prefs.countryAdminLandingPage : defaultPageFor('admin'),
    density: prefs.countryAdminDensity || 'comfortable', idleReminderMinutes: prefs.countryAdminIdleReminderMinutes || 30,
    highRiskAlerts: prefs.countryAdminHighRiskAlerts !== false, escalationAlerts: prefs.countryAdminEscalationAlerts !== false };
}
export async function loadCountryAdminSettingsPage(request) {
  const context = await countryAdminAccess(request);
  const section = z.enum(['profile', 'business', 'payments', 'notifications', 'security', 'delivery']).parse(request.query?.section || 'profile');
  const activeSessions = await Device.countDocuments({ userId: context.actor._id, revokedAt: null });
  const unreadAlerts = await Notification.countDocuments({ userId: context.actor._id, ...context.countryScope, type:'country_admin_work', readAt:null,
    $or:[{expiresAt:null},{expiresAt:mongoose.trusted({$gt:new Date()})}] });
  const preferences = { ...preferencesFor(context.actor), version: context.actorVersion };
  const countries = context.country ? context.countries.filter(row => row.code === context.country) : context.countries;
  const rows = countries.flatMap(row => [
    { id: row.code + '-calendar', cells: ['Reporting calendar', row.code, row.timeZone] },
    { id: row.code + '-currency', cells: ['Market currency', row.code, row.currency] },
    { id: row.code + '-status', cells: ['Operational market', row.code, 'Active and assigned'] },
  ]);
  // Shared delivery with neighbours, set for each delivery area.
  const deliveryZones = section === 'delivery' ? (await ShippingZone.find({ country: { $in: countries.map(row => row.code) } })
    .select('publicId country name cities currency standardFeeMinor active sharedDelivery updatedAt').sort({ country: 1, name: 1 }).limit(200).lean())
    .map(zone => ({ publicId: zone.publicId, country: zone.country, name: zone.name, cities: zone.cities || [], currency: zone.currency, active: zone.active !== false,
      standardFeeMinor: Number(zone.standardFeeMinor || 0), version: new Date(zone.updatedAt || 0).toISOString(),
      shared: { enabled: zone.sharedDelivery?.enabled === true, feeMinor: Number(zone.sharedDelivery?.feeMinor || 0), weekdays: zone.sharedDelivery?.weekdays || [], cutoffHour: zone.sharedDelivery?.cutoffHour ?? 18 } })) : [];
  // Neighbourhood shops that applied to hold parcels for buyers.
  const pickupAgents = section === 'delivery' ? await pickupAgentsForAdmin(countries.map(row => row.code)) : [];
  await assertCountryAdminReadAccess(request, context);
  return { kind: 'settings', deliveryZones, pickupAgents, pageId: 'admin-settings', context: countryAdminPublicContext(context), country: context.country, timeZone: context.timeZone,
    section, preferences, profile: { name: context.actor.name, teamName: context.actor.roleProfile?.businessName || '', email: context.actor.email,
      phone: context.actor.phone, registrationCountry: context.actor.country, bio: context.actor.roleProfile?.bio || '', version: context.actorVersion },
    coverage: context.grant ? { startsAt: context.grant.startsAt, expiresAt: context.grant.expiresAt } : null,
    security: { mfaEnabled: context.actor.security.mfaEnabled, activeSessions }, unreadAlerts,
    landingOptions: DASHBOARD_PAGES.admin.map(([id, label]) => ({ id, label })),
    columns: ['Control', 'Country', 'Current value'], rows, page: { count: rows.length, total: rows.length, hasMore: false, next: '' },
    exportHref: '/admin/settings/export.csv' + (context.country ? '?country=' + context.country : '') };
}

export async function saveCountryAdminSettings(request, input) {
  const values = z.object({ version, defaultCountry: z.string().regex(/^(?:[A-Z]{2})?$/).optional(),
    reportingPeriod: z.enum(['30days', '7months', 'year']).optional(), landingPage: z.enum(Object.keys(COUNTRY_ADMIN_LIVE_ROUTES)).optional(),
    density: z.enum(['comfortable', 'compact']).optional(), idleReminderMinutes: z.union([z.number(),z.string().regex(/^\d+$/)])
      .pipe(z.coerce.number().int().refine(value => [15, 30, 60].includes(value), 'Choose a supported reminder interval.')).optional() }).parse(settingsInput(input,['version','defaultCountry','reportingPeriod','landingPage','density','idleReminderMinutes']));
  if (Object.keys(values).length < 2) throw new AppError('Choose a workspace preference before saving.', 422, 'COUNTRY_ADMIN_SETTINGS_EMPTY');
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const context = await countryAdminAccess(request, { session });
      if (values.version !== context.actorVersion) throw new AppError('Your preferences changed. Reload before saving.', 409, 'COUNTRY_ADMIN_SETTINGS_VERSION_CONFLICT');
      const { version: _version, ...changes } = values, preferences = { ...preferencesFor(context.actor), ...changes };
      if (preferences.defaultCountry && !context.countries.some(row => row.code === preferences.defaultCountry)) throw new AppError('Choose an assigned active country.', 403, 'COUNTRY_ADMIN_COUNTRY_FORBIDDEN');
      await fenceCountryAdminAccess(context, session, { allMarkets: true });
      const changed = await User.updateOne({ _id: context.actor._id, __v: context.actorVersion }, { $set: {
        'preferences.countryAdminDefaultCountry': preferences.defaultCountry,
        'preferences.countryAdminReportingPeriod': preferences.reportingPeriod, 'preferences.countryAdminLandingPage': preferences.landingPage,
        'preferences.countryAdminDensity': preferences.density, 'preferences.countryAdminIdleReminderMinutes': preferences.idleReminderMinutes }, $inc: { __v: 1 } }, { session });
      if (changed.modifiedCount !== 1) throw new AppError('Your preferences changed. Reload before saving.', 409, 'COUNTRY_ADMIN_SETTINGS_VERSION_CONFLICT');
      await writeAudit(request, 'country_admin.preferences_saved', { session, actor: context.actor, targetType: 'user', targetPublicId: context.actor.publicId,
        country: preferences.defaultCountry || context.country || context.countries[0].code, metadata: { defaultCountry: preferences.defaultCountry,
          reportingPeriod: preferences.reportingPeriod, landingPage: preferences.landingPage, density: preferences.density, idleReminderMinutes: preferences.idleReminderMinutes } });
      result = { ...preferences, version: context.actorVersion + 1 };
    });
    return result;
  } finally { await session.endSession(); }
}

async function savePersonalFields(request, values, fields, action) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const context = await countryAdminAccess(request, { session });
      if (values.version !== context.actorVersion) throw new AppError('Your settings changed. Reload before saving.', 409, 'COUNTRY_ADMIN_SETTINGS_VERSION_CONFLICT');
      await fenceCountryAdminAccess(context, session);
      const changed = await User.updateOne({ _id: context.actor._id, __v: context.actorVersion }, { $set: fields, $inc: { __v: 1 } }, { session });
      if (changed.modifiedCount !== 1) throw new AppError('Your settings changed. Reload before saving.', 409, 'COUNTRY_ADMIN_SETTINGS_VERSION_CONFLICT');
      await writeAudit(request, action, { session, actor: context.actor, targetType: 'user', targetPublicId: context.actor.publicId, country: context.country || context.countries[0].code,
        metadata:{changedFields:Object.keys(fields)} });
      result = { version: context.actorVersion + 1 };
    });
    return result;
  } finally { await session.endSession(); }
}
export async function saveCountryAdminProfile(request, input) {
  const values = z.object({ version, name: z.string().trim().min(2).max(120), teamName: z.string().trim().max(140).default(''), bio: z.string().trim().max(1000).default('') }).parse(settingsInput(input,['version','name','teamName','bio']));
  return savePersonalFields(request, values, { name: values.name, 'roleProfile.businessName': values.teamName, 'roleProfile.bio': values.bio }, 'country_admin.profile_saved');
}
export async function saveCountryAdminCommunication(request, input) {
  const checked = value => [true, 'true', 'on', '1'].includes(value);
  const toggle = z.union([z.boolean(), z.enum(['on', 'true', 'false', '1', '0'])]).optional();
  const values = z.object({ version, highRiskAlerts: toggle, escalationAlerts: toggle }).parse(settingsInput(input,['version','highRiskAlerts','escalationAlerts']));
  return savePersonalFields(request, values, { 'preferences.countryAdminHighRiskAlerts': checked(values.highRiskAlerts),
    'preferences.countryAdminEscalationAlerts': checked(values.escalationAlerts) }, 'country_admin.communication_saved');
}
