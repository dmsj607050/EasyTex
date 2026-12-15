import { BookOpen, Info } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { Callout, OptionPills, SettingRow, SettingsCard, SettingsSection, SettingsSwitch } from './SettingsParts';

type SourceKey = 'crossref' | 'arxiv' | 'semanticScholar' | 'localPdf';
type CitationStyle = 'ieee' | 'acm' | 'apa' | 'gb-t-7714';

interface SourceMeta {
  key: SourceKey;
  labelKey: string;
  descKey: string;
  testId: string;
}

const SOURCES: SourceMeta[] = [
  {
    key: 'crossref',
    labelKey: 'settings.literature.crossref',
    descKey: 'settings.literature.crossrefDesc',
    testId: 'settings-literature-source-crossref',
  },
  {
    key: 'arxiv',
    labelKey: 'settings.literature.arxiv',
    descKey: 'settings.literature.arxivDesc',
    testId: 'settings-literature-source-arxiv',
  },
  {
    key: 'semanticScholar',
    labelKey: 'settings.literature.semanticScholar',
    descKey: 'settings.literature.semanticScholarDesc',
    testId: 'settings-literature-source-semantic-scholar',
  },
  {
    key: 'localPdf',
    labelKey: 'settings.literature.localPdf',
    descKey: 'settings.literature.localPdfDesc',
    testId: 'settings-literature-source-local-pdf',
  },
];

const CITATION_STYLES: Array<{ value: CitationStyle; labelKey: string; testId: string }> = [
  { value: 'ieee', labelKey: 'settings.literature.styleIeee', testId: 'settings-literature-style-ieee' },
  { value: 'acm', labelKey: 'settings.literature.styleAcm', testId: 'settings-literature-style-acm' },
  { value: 'apa', labelKey: 'settings.literature.styleApa', testId: 'settings-literature-style-apa' },
  { value: 'gb-t-7714', labelKey: 'settings.literature.styleGb', testId: 'settings-literature-style-gb-t-7714' },
];

export function LiteratureSection() {
  const { t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const literature = settings.literature;

  return (
    <SettingsSection
      id="literature"
      icon={BookOpen}
      title={t('settings.nav.literature')}
      description={t('settings.literature.desc')}
    >
      <div role="group" aria-label={t('settings.literature.sourcesAria')} className="space-y-2.5">
        <SettingsCard>
          <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
            <div className="min-w-0">
              <h3 className="text-[12.5px] font-medium text-ink">
                {t('settings.literature.sourcesLabel')}
              </h3>
              <p className="mt-0.5 max-w-[56ch] text-[11.5px] leading-relaxed text-muted">
                {t('settings.literature.sourcesDesc')}
              </p>
            </div>
            <Badge variant="neutral" size="xs" dot>
              {t('settings.literature.sourcesBadge')}
            </Badge>
          </div>
          {SOURCES.map((source) => (
            <SettingsSwitch
              key={source.key}
              testId={source.testId}
              checked={literature.sources[source.key]}
              onChange={(checked) =>
                updateSettings({ literature: { sources: { [source.key]: checked } } })
              }
              label={t(source.labelKey)}
              description={t(source.descKey)}
            />
          ))}
        </SettingsCard>
      </div>

      <SettingsCard>
        <SettingsSwitch
          testId="settings-literature-auto-fetch"
          checked={literature.autoFetchMetadata}
          onChange={(checked) => updateSettings({ literature: { autoFetchMetadata: checked } })}
          label={t('settings.literature.autoFetch')}
          description={t('settings.literature.autoFetchDesc')}
        />

        <SettingRow
          label={t('settings.literature.citationLabel')}
          description={t('settings.literature.citationDesc')}
        >
          <OptionPills
            ariaLabel={t('settings.literature.citationLabel')}
            testId="settings-literature-citation-style"
            value={literature.defaultCitationStyle}
            onChange={(value) => updateSettings({ literature: { defaultCitationStyle: value } })}
            options={CITATION_STYLES.map((style) => ({
              value: style.value,
              label: t(style.labelKey),
              testId: style.testId,
            }))}
          />
        </SettingRow>

        <SettingRow
          label={t('settings.literature.pdfPathLabel')}
          description={t('settings.literature.pdfPathDesc')}
          htmlFor="setting-literature-pdf-path"
        >
          <input
            id="setting-literature-pdf-path"
            data-testid="settings-literature-pdf-path"
            className="input-base mono w-[210px] max-w-full"
            value={literature.pdfStorage}
            onChange={(event) =>
              updateSettings({ literature: { pdfStorage: event.target.value } })
            }
            placeholder={t('settings.literature.pdfPathPlaceholder')}
            spellCheck={false}
            autoComplete="off"
          />
        </SettingRow>
      </SettingsCard>

      <Callout tone="info" icon={Info} title={t('settings.literature.calloutTitle')} testId="settings-literature-callout">
        {t('settings.literature.calloutDesc')}
      </Callout>
    </SettingsSection>
  );
}
