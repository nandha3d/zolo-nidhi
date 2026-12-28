import Image from 'next/image';
import type { ReactNode } from 'react';
import { ModuleThemeRoot } from '@/components/layout/ModuleThemeSync';
import { getDictionary, getDictionarySync } from '@/lib/i18n';
import { readDisplay } from '@/lib/nidhi/workspaceSettings';
import { displayTheme } from '@/lib/nidhi/workspaceDisplay';

export async function loadNidhiBrand(tenantId: string) {
  const display = await readDisplay(tenantId);
  const preferences = display?.preferences;
  const dict = preferences ? getDictionarySync(preferences.language) : await getDictionary(tenantId);
  return { display, dict };
}

export function NidhiBrand({ display, children }: {
  display: Awaited<ReturnType<typeof readDisplay>>;
  children: ReactNode;
}) {
  if (!display?.revision) return children;
  const prefs = display.preferences;
  return (
    <ModuleThemeRoot language={prefs.language} theme={displayTheme(prefs.theme, prefs)}>
      {children}
    </ModuleThemeRoot>
  );
}

export function BrandTitle({ display, title, id }: {
  id: string;
  display: Awaited<ReturnType<typeof readDisplay>>;
  title: string;
}) {
  return <h1 id={id}>{display?.logo && <Image src={display.logo} alt="" width={48} height={48} unoptimized />}
    {display?.preferences.brand || title}</h1>;
}
