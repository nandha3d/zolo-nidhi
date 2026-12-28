'use client';

import { ModuleThemeRoot } from '@/components/layout/ModuleThemeSync';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import type { en } from '@/i18n/en';
import { THEME_PRESETS } from '@/lib/themes';
import { NIDHI_CUSTOMER_SETTINGS_API_PATH, NIDHI_PRODUCT_NAME } from '@/lib/nidhi/edition';
import { displayTheme, workspaceFormats, type DisplayPreferences } from '@/lib/nidhi/workspaceDisplay';
import type { displayHistory } from '@/lib/nidhi/workspaceSettings';
import { ActionButton, InlineNotice, ModalDialog, PanelCard, SectionTabs, TimelineList } from '@/components/nidhi/ui';
import { useWorkspaceFormats } from '@/components/nidhi/WorkspaceFormats';

const subscribe = () => () => {};
type Preferences = DisplayPreferences;
type Section = 'region' | 'money' | 'appearance';
type Option = { value: string; label: string };

export default function SettingsClient({ display, copy, labels, languages, zones, sampleTime, branch, history, children }: {
  display: { preferences: Preferences; revision: number; logo: string | null };
  copy: typeof en.nidhi;
  labels: typeof en.settings;
  languages: { code: string; nativeName: string }[];
  zones: string[];
  sampleTime: string;
  branch: string;
  history: Awaited<ReturnType<typeof displayHistory>>;
  children: ReactNode;
}) {
  const router = useRouter();
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const formats = useWorkspaceFormats();
  const [tab, setTab] = useState('defaults');
  const [section, setSection] = useState<Section>();
  const [draft, setDraft] = useState(display.preferences);
  const [revision, setRevision] = useState(display.revision);
  const [logo, setLogo] = useState<string | null>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = display.preferences;
  const shown = section ? draft : current;
  const preview = workspaceFormats(shown.language, shown);
  const time = new Date(sampleTime);
  const sample = '1234567.89';
  const choices: Partial<Record<keyof Preferences, Option[]>> = {
    language: languages.map(lang => ({ value: lang.code, label: lang.nativeName })),
    theme: [{ value: 'default', label: labels.themeDefault }, ...THEME_PRESETS.map(t => ({ value: t.key, label: t.name })),
      { value: 'custom', label: copy.wsCustom }],
    zone: [{ value: '', label: copy.wsAutomatic }, ...zones.map(value => ({ value, label: value }))],
    date: (['medium', 'dmy', 'iso'] as const).map(date => ({ value: date,
      label: workspaceFormats(shown.language, { ...shown, date }).calendar.format(time) })),
    clock: (['auto', '12', '24'] as const).map(clock => ({ value: clock,
      label: clock === 'auto' ? copy.wsAutomatic : clock + ' · ' + workspaceFormats(shown.language, { ...shown, clock }).timestamps.format(time) })),
    currency: [{ value: 'symbol', label: '₹' }, { value: 'code', label: 'INR' }],
    grouping: (['indian', 'international'] as const).map(grouping => ({ value: grouping,
      label: workspaceFormats(shown.language, { ...shown, grouping }).numbers.format(Number(sample)) })),
  };
  const names: Record<string, string> = {
    language: copy.customerLanguage, zone: copy.wsZone, date: copy.wsDate, clock: copy.wsClock,
    currency: labels.currencySymbol, grouping: copy.wsGroup, theme: labels.themeTitle, brand: labels.appName,
    primary: copy.wsPrimary, accent: copy.wsAccent, logo: copy.wsLogo,
  };
  const sections: Record<Section, { title: string; icon: string; fields: (keyof Preferences)[] }> = {
    region: { title: copy.wsRegion, icon: 'language', fields: ['language', 'zone', 'date', 'clock'] },
    money: { title: labels.currency, icon: 'currency_rupee', fields: ['currency', 'grouping'] },
    appearance: { title: labels.themeTitle, icon: 'palette', fields: ['brand', 'theme'] },
  };
  function describe(field: string, value: string | boolean) {
    if (typeof value === 'boolean') return value ? labels.enabled : labels.disabled;
    return choices[field as keyof Preferences]?.find(option => option.value === value)?.label || value || NIDHI_PRODUCT_NAME;
  }
  function open(key: Section) {
    setDraft(current);
    setRevision(display.revision);
    setLogo(undefined);
    setSaved(false);
    setError('');
    setSection(key);
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(NIDHI_CUSTOMER_SETTINGS_API_PATH, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-branch-id': branch },
        body: JSON.stringify({ preferences: draft, revision, logo }),
      });
      if (!response.ok) {
        const body = await response.json();
        setError(response.status === 409 ? copy.wsStale : body.error === 'contrast' ? copy.wsContrast :
          body.error === 'logo' ? copy.wsLogoError : copy.readError);
        return;
      }
      setSection(undefined);
      setSaved(true);
      router.refresh();
    } catch {
      setError(copy.readError);
    } finally {
      setBusy(false);
    }
  }
  function pickLogo(file?: File) {
    if (!file) return;
    setError('');
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size >= 512 * 1024) return setError(copy.wsLogoError);
    setBusy(true);
    const reader = new FileReader();
    reader.onloadend = () => setBusy(false);
    reader.onload = () => setLogo(String(reader.result));
    reader.onerror = () => setError(copy.wsLogoError);
    reader.readAsDataURL(file);
  }
  const palette = displayTheme(shown.theme, shown);
  const image = logo === undefined ? display.logo : logo;
  return (
    <>
      <SectionTabs variant="pill-bar" activeTab={tab} onChange={setTab} ariaLabel={copy.wsScope} tabs={[
        { id: 'defaults', label: copy.wsInherit, icon: 'tune' },
        { id: 'services', label: copy.wsAccess, icon: 'admin_panel_settings' },
        { id: 'history', label: copy.wsHistory, icon: 'history' },
      ]} />
      {saved && <InlineNotice tone="success" message={labels.systemSaved} />}
      {tab === 'services' && children}
      {tab === 'defaults' && <div className="nidhi-settings-grid">
        {(Object.keys(sections) as Section[]).map(key => {
          const group = sections[key];
          return <PanelCard key={key} title={group.title} icon={group.icon} variant="tinted"
            headerAction={<ActionButton icon="edit" disabled={!ready} size="sm" ariaLabel={labels.edit + ' · ' + group.title}
              onClick={() => open(key)}>{labels.edit}</ActionButton>}>
            <dl className="nidhi-kv-grid">
              {group.fields.map(field => <div key={field} className="nidhi-kv-item"><dt>{names[field]}</dt>
                <dd>{describe(field, current[field])}</dd></div>)}
            </dl>
            {key === 'money' && <output className="nidhi-settings-sample">{formats.amount(sample)}</output>}
            {key === 'region' && <output className="nidhi-settings-sample" suppressHydrationWarning>{formats.timestamps.format(time)}</output>}
            {key === 'appearance' && <div className="nidhi-settings-sample">
              {display.logo && <Image src={display.logo} alt={copy.wsLogo} width={96} height={96} className="workspace-brand-logo" unoptimized />}
              {current.brand || NIDHI_PRODUCT_NAME}
            </div>}
          </PanelCard>;
        })}
      </div>}
      {tab === 'history' && <PanelCard title={copy.wsHistory} icon="history">
        <TimelineList emptyMessage={copy.customerNoAuditEvents} events={history.map(row => ({
          id: row.revision, title: row.actor, timestamp: formats.timestamps.format(new Date(row.when)),
          detail: row.changes.map(change => names[change.field] + ' · ' + describe(change.field, change.before) +
            ' → ' + describe(change.field, change.after)).join(' · '),
        }))} />
      </PanelCard>}
      {section && <ModalDialog open title={sections[section].title} icon={sections[section].icon} size="md"
        closeLabel={copy.customerCloseBtn} onClose={() => { if (!busy) setSection(undefined); }}
        footer={<ActionButton disabled={busy || error === copy.wsStale || error === copy.wsLogoError} onClick={save} icon="save">{labels.save}</ActionButton>}>
        <div className="nidhi-settings-fields">
          {sections[section].fields.map(field => <label key={field}>{names[field]}
            {field === 'brand' ? <input className="form-control" value={draft.brand} placeholder={NIDHI_PRODUCT_NAME}
              maxLength={48} onChange={event => setDraft({ ...draft, brand: event.target.value })} /> :
              <select className="form-control" name={field} value={draft[field]}
                onChange={event => setDraft({ ...draft, [field]: event.target.value })}>
                {choices[field]?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>}
          </label>)}
          {section === 'appearance' && <>
            {(['primary', 'accent'] as const).map(field => <label key={field}>{names[field]}
              <input type="color" value={palette[field]} disabled={draft.theme !== 'custom'}
                onChange={event => setDraft({ ...draft, [field]: event.target.value })} />
            </label>)}
            <label>{copy.wsLogo}<input type="file" accept="image/png,image/jpeg" onChange={e => pickLogo(e.target.files?.[0])} /></label>
            {image && <ActionButton variant="ghost" onClick={() => { setLogo(null); setError(''); }}>{copy.wsRemove}</ActionButton>}
          </>}
        </div>
        <output className="nidhi-settings-sample" aria-label={copy.wsPreview}>
          {section === 'region' && preview.timestamps.format(time)}
          {section === 'money' && preview.amount(sample)}
          {section === 'appearance' && <ModuleThemeRoot theme={palette} className="nidhi-settings-preview">
            {image && <Image src={image} alt={copy.wsLogo} width={96} height={96} className="workspace-brand-logo" unoptimized />}
            <span>{draft.brand || NIDHI_PRODUCT_NAME}</span>
            <span>{draft.brand || NIDHI_PRODUCT_NAME}</span>
          </ModuleThemeRoot>}
        </output>
        {error && <InlineNotice message={error} tone="danger" role="alert" />}
      </ModalDialog>}
    </>
  );
}
