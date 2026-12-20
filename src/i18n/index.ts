import { useCallback } from 'react';
import { useAppStore } from '@/store/useAppStore';
import type { Locale } from '@/types';
import { baseMessages } from './base';
import { dashboardMessages } from './modules/dashboard';
import { editorMessages } from './modules/editor';
import { smartTableMessages } from './modules/smartTable';
import { literatureMessages } from './modules/literature';
import { experimentMessages } from './modules/experiment';
import { figureMessages } from './modules/figure';
import { venueMessages } from './modules/venue';
import { reviewMessages } from './modules/review';
import { settingsMessages } from './modules/settings';
import { latexMessages } from './modules/latex';
import { pdfPreviewMessages } from './modules/pdfPreview';
import { filesMessages } from './modules/files';
import { diagnosticsMessages } from './modules/diagnostics';
import { visualMessages } from './modules/visual';
import { accountMessages } from './modules/account';
import { collabMessages } from './modules/collab';
import type { LocaleMessages } from './types';

const messages: LocaleMessages = {
  ...baseMessages,
  ...dashboardMessages,
  ...editorMessages,
  ...smartTableMessages,
  ...literatureMessages,
  ...experimentMessages,
  ...figureMessages,
  ...venueMessages,
  ...reviewMessages,
  ...settingsMessages,
  // V0.2 modules are spread last so updated real-LaTeX copy overrides V0.1 demo strings.
  ...filesMessages,
  ...diagnosticsMessages,
  ...pdfPreviewMessages,
  ...latexMessages,
  ...visualMessages,
  ...accountMessages,
  ...collabMessages,
};

export type TranslateFn = (
  key: string,
  vars?: Record<string, string | number>,
  fallback?: string,
) => string;

export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>,
  fallback?: string,
): string {
  const entry = messages[key];
  let text = entry ? entry[locale] ?? entry.zh : fallback ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function useI18n() {
  const locale = useAppStore((s) => s.settings.locale);
  const t = useCallback<TranslateFn>(
    (key, vars, fallback) => translate(locale, key, vars, fallback),
    [locale],
  );
  return { locale, t, isZh: locale === 'zh' };
}

export { messages };
