import { getThemePreset } from '@/lib/themes';
import { getAppConfig } from '@/lib/appConfig';
import { NIDHI_APP_TYPE } from './edition';
import { formatIndianDate, formatIndianInr, formatIndianNumber } from './indianFormat';

export type DisplayPreferences = {
  language: string;
  theme: string;
  primary: string;
  accent: string;
  zone: string;
  date: 'medium' | 'dmy' | 'iso';
  clock: 'auto' | '12' | '24';
  currency: 'symbol' | 'code';
  grouping: 'indian' | 'international';
  brand: string;
};

export function displayTheme(key: string, prefs?: DisplayPreferences) {
  const base = getAppConfig(NIDHI_APP_TYPE);
  if (key === 'custom' && prefs) {
    return {
      primary: prefs.primary,
      primaryDark: 'color-mix(in srgb, ' + prefs.primary + ' 75%, black)',
      primaryLight: 'color-mix(in srgb, ' + prefs.primary + ' 10%, white)',
      accent: prefs.accent,
    };
  }
  const preset = getThemePreset(key);
  return {
    primary: preset?.primary ?? base.primaryColor,
    primaryDark: preset?.primaryDark ?? base.primaryDark,
    primaryLight: preset?.primaryLight ?? base.primaryLight,
    accent: preset?.accent ?? base.accentColor,
  };
}

export function workspaceFormats(language: string, prefs?: DisplayPreferences) {
  const locale = prefs?.grouping === 'international' ? 'en-US' : 'en-IN';
  const numbers = new Intl.NumberFormat(locale);
  const money = new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'INR', currencyDisplay: prefs?.currency ?? 'symbol',
  });
  const dateOptions: Intl.DateTimeFormatOptions = prefs && prefs.date !== 'medium'
    ? { day: '2-digit', month: '2-digit', year: 'numeric' }
    : { dateStyle: 'medium' };
  const dateLocale = prefs?.date === 'iso' ? 'sv-SE' : prefs?.date === 'dmy' ? 'en-GB' : language;
  const calendar = new Intl.DateTimeFormat(dateLocale, { ...dateOptions, timeZone: 'UTC' });
  const timestamps = new Intl.DateTimeFormat(dateLocale, {
    ...(prefs && prefs.date !== 'medium' ? { ...dateOptions, hour: '2-digit', minute: '2-digit' } : { dateStyle: 'medium', timeStyle: 'short' }),
    timeZone: prefs?.zone || undefined,
    hour12: prefs && prefs.clock !== 'auto' ? prefs.clock === '12' : undefined,
  });
  function amount(value: Parameters<typeof formatIndianInr>[0]) {
    if (!prefs || value == null || value === '') return formatIndianInr(value);
    const decimal = String(value).replaceAll(',', '');
    return /^-?\d+(?:\.\d+)?$/.test(decimal) ? money.format(decimal as `${number}`) : String(value);
  }
  function day(value: Parameters<typeof formatIndianDate>[0]) {
    if (!prefs || prefs.date === 'medium' || !value) return formatIndianDate(value);
    const parsed = new Date(value.slice(0, 10));
    return Number.isNaN(parsed.getTime()) ? formatIndianDate(value) : calendar.format(parsed);
  }
  // Raw decimal columns keep their original representation until the company
  // opts into a different currency display or grouping convention.
  function value<T extends string | number | null | undefined>(raw: T): T | string {
    if (!prefs || (prefs.grouping === 'indian' && prefs.currency === 'symbol')) return raw;
    return amount(raw);
  }
  function calendarValue(raw: string | null | undefined) {
    if (!prefs || prefs.date === 'medium') return raw;
    return day(raw);
  }
  function eventTime(raw: string | null | undefined) {
    if (!raw || !prefs || (!prefs.zone && prefs.clock === 'auto' && prefs.date === 'medium')) return raw;
    const instant = new Date(raw);
    return Number.isNaN(instant.getTime()) ? raw : timestamps.format(instant);
  }
  return { numbers, money, calendar, timestamps, amount, day, value, calendarValue, eventTime,
    count: prefs?.grouping === 'international' ? (value: number) => numbers.format(value) : formatIndianNumber };
}
