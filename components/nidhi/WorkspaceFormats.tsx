'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { workspaceFormats, type DisplayPreferences } from '@/lib/nidhi/workspaceDisplay';

const FormatContext = createContext<ReturnType<typeof workspaceFormats> | null>(null);

export function WorkspaceFormats({ language, preferences, children }: {
  language: string;
  preferences?: DisplayPreferences;
  children: ReactNode;
}) {
  const formats = useMemo(() => workspaceFormats(language, preferences), [language, preferences]);
  return <FormatContext.Provider value={formats}>{children}</FormatContext.Provider>;
}

export function useWorkspaceFormats() {
  const formats = useContext(FormatContext);
  if (!formats) throw new Error('NIDHI_DISPLAY_CONTEXT_REQUIRED');
  return formats;
}
