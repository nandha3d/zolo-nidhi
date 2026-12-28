import 'server-only';
import sharp from 'sharp';
import { z } from 'zod';
import prisma from '@/lib/db';
import { invalidateTenantCache } from '@/lib/cache/tenantCache';
import { getCurrentLanguage, supportedLanguages } from '@/lib/i18n';
import { getThemePreset, THEME_SETTING_KEY } from '@/lib/themes';
import { getSetting } from '@/lib/tenant';
import { isNidhiSettingsEnabled, NIDHI_SETTINGS_FLAG } from '@/lib/features';
import { NIDHI_APP_TYPE } from './edition';
import { displayTheme, workspaceFormats, type DisplayPreferences } from './workspaceDisplay';

const key = 'nidhi_display_preferences';
const action = 'nidhi_display_changed';
const hex = z.string().regex(/^#[\da-f]{6}$/i);
export const zones = Array.from(new Set(['UTC', 'Asia/Kolkata', ...Intl.supportedValuesOf('timeZone')]));

function readableOnWhite(color: string) {
  const channels = color.slice(1).match(/../g);
  if (!channels || channels.length !== 3) return false;
  const [r, g, b] = channels.map(channel => {
    const c = parseInt(channel, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5;
}

const preferenceSchema = z.object({
  language: z.string().refine(value => supportedLanguages.some(item => item.code === value)),
  theme: z.string().refine(value => ['default', 'custom'].includes(value) || !!getThemePreset(value)),
  primary: hex,
  accent: hex,
  zone: z.string().refine(value => !value || zones.includes(value)),
  clock: z.enum(['auto', '12', '24']),
  date: z.enum(['medium', 'dmy', 'iso']),
  currency: z.enum(['code', 'symbol']),
  grouping: z.enum(['indian', 'international']),
  brand: z.string().trim().max(48),
}).strict();

const storedSchema = z.object({ preferences: preferenceSchema, revision: z.number().int().positive(),
  logo: z.string().startsWith('data:image/png;base64,').nullable() });
export const settingsCommand = z.object({
  preferences: preferenceSchema,
  revision: z.number().int().nonnegative(),
  logo: z.string().max(700000).nullable().optional(),
}).strict();

export async function readDisplay(tenantId: string) {
  if (!await isNidhiSettingsEnabled(tenantId)) return undefined;
  // Route handlers and the rendering worker may have separate TTL caches.
  const row = await prisma.appSetting.findUnique({ where: { tenantId_key: { tenantId, key } }, select: { value: true } });
  if (row) {
    try {
      const stored = storedSchema.safeParse(JSON.parse(row.value));
      if (stored.success) return stored.data;
    } catch {
      // A damaged preference must not prevent staff from accessing the workspace.
    }
    return undefined;
  }
  const preset = await getSetting(tenantId, THEME_SETTING_KEY);
  const theme = getThemePreset(preset)?.key ?? 'default';
  const colors = displayTheme(theme);
  const preferences: DisplayPreferences = {
    language: await getCurrentLanguage(tenantId), theme, primary: colors.primary, accent: colors.accent,
    zone: '', clock: 'auto', date: 'medium', currency: 'symbol', grouping: 'indian', brand: '',
  };
  return { preferences, revision: 0, logo: null };
}

export async function mobileDisplay(tenantId: string) {
  const display = await readDisplay(tenantId);
  if (!display?.revision) return undefined;
  const prefs = display.preferences;
  return workspaceFormats(prefs.language, prefs);
}

async function normalizeLogo(input: string) {
  if (!/^data:image\/(png|jpeg);base64,/.test(input)) return null;
  const bytes = Buffer.from(input.split(',')[1], 'base64');
  const image = sharp(bytes, { limitInputPixels: 4096 * 4096 });
  const { format } = await image.metadata();
  if (format !== 'png' && format !== 'jpeg') return null;
  const png = await image.rotate().resize(96, 96, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  return 'data:image/png;base64,' + png.toString('base64');
}

export async function saveDisplay(actor: { tenantId: string; userId: string; branchId: string; role: string },
  input: z.infer<typeof settingsCommand>) {
  const { tenantId, userId, branchId } = actor;
  const { preferences, revision } = input;
  if (actor.role !== 'superadmin') return 'denied';
  if (preferences.theme === 'custom' && !readableOnWhite(preferences.primary)) return 'contrast';
  const logo = input.logo ? await normalizeLogo(input.logo).catch(() => null) : input.logo;
  if (input.logo != null && !logo) return 'logo';
  const initial = await readDisplay(tenantId);
  if (!initial) return 'denied';
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
    const flag = await tx.appSetting.findUnique({ where: { tenantId_key: { tenantId, key: NIDHI_SETTINGS_FLAG } } });
    const user = await tx.user.findFirst({ where: { tenantId, id: userId, appType: NIDHI_APP_TYPE,
      role: 'superadmin', status: 'active', deletedAt: null }, select: { name: true, username: true } });
    if (!user || flag?.value !== '1') return 'denied';
    const where = { tenantId_key: { tenantId, key } };
    const row = await tx.appSetting.findUnique({ where });
    const previous = row ? storedSchema.parse(JSON.parse(row.value)) : initial;
    if (previous.revision !== revision || (!row && revision !== 0)) return 'stale';
    const next = { preferences, revision: revision + 1, logo: logo === undefined ? previous.logo : logo };
    if (JSON.stringify(previous.preferences) === JSON.stringify(preferences) && previous.logo === next.logo) {
      return 'saved';
    }
    const value = JSON.stringify(next);
    await tx.appSetting.upsert({ where, create: { tenantId, key, value, group: 'nidhi_display' }, update: { value } });
    const audit = (state: typeof previous) => JSON.stringify({
      ...state.preferences, logo: !!state.logo,
      logoChanged: previous.logo !== next.logo, revision: state.revision, actor: user.name || user.username, branchId,
    });
    await tx.auditLog.create({ data: { tenantId, userId, action, entityType: key, entityId: tenantId,
      oldValue: audit(previous), newValue: audit(next) } });
    return 'saved';
  });
  if (result === 'saved') invalidateTenantCache(tenantId);
  return result;
}

export async function displayHistory(tenantId: string) {
  const rows = await prisma.auditLog.findMany({ where: { tenantId, action, entityType: key, entityId: tenantId },
    orderBy: { createdAt: 'desc' }, take: 30, select: { createdAt: true, oldValue: true, newValue: true } });
  return rows.map(row => {
    const before = JSON.parse(row.oldValue!) as Record<string, string | boolean>;
    const after = JSON.parse(row.newValue!) as Record<string, string | boolean>;
    const fields = [...Object.keys(preferenceSchema.shape), 'logo'];
    return { revision: String(after.revision), when: row.createdAt.toISOString(), actor: String(after.actor),
      changes: fields.filter(field => before[field] !== after[field] || (field === 'logo' && after.logoChanged)).map(field => ({
        field, before: before[field], after: after[field],
      })) };
  });
}
