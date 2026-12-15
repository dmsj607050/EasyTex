import { Check, Languages, Monitor, Moon, Sun } from 'lucide-react';
import type { Theme } from '@/types';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/useAppStore';
import { OptionPills, SettingRow, SettingsCard, SettingsSection, SettingsSwitch } from './SettingsParts';

interface ThemeOption {
  value: Theme;
  labelKey: string;
  descKey: string;
  icon: typeof Moon;
  testId: string;
}

const THEME_OPTIONS: ThemeOption[] = [
  {
    value: 'dark',
    labelKey: 'settings.appearance.themeDark',
    descKey: 'settings.appearance.themeDarkDesc',
    icon: Moon,
    testId: 'settings-theme-dark',
  },
  {
    value: 'light',
    labelKey: 'settings.appearance.themeLight',
    descKey: 'settings.appearance.themeLightDesc',
    icon: Sun,
    testId: 'settings-theme-light',
  },
];

function ThemeThumb({ theme }: { theme: Theme }) {
  const dark = theme === 'dark';
  return (
    <div
      aria-hidden="true"
      className="flex h-[54px] w-[78px] shrink-0 overflow-hidden rounded-md border"
      style={{ borderColor: dark ? '#2b3747' : '#c8d1dc', background: dark ? '#0d1117' : '#f8f9fb' }}
    >
      <div
        className="flex w-[21px] flex-col gap-[3px] p-[5px]"
        style={{ background: dark ? '#0a0e13' : '#eef1f5' }}
      >
        <span className="h-[3px] w-[10px] rounded-full" style={{ background: dark ? '#6b9bff' : '#2563d9' }} />
        <span className="h-[3px] w-[8px] rounded-full" style={{ background: dark ? '#2b3747' : '#c8d1dc' }} />
        <span className="h-[3px] w-[9px] rounded-full" style={{ background: dark ? '#2b3747' : '#c8d1dc' }} />
        <span className="h-[3px] w-[7px] rounded-full" style={{ background: dark ? '#2b3747' : '#c8d1dc' }} />
      </div>
      <div
        className="flex flex-1 flex-col gap-[3px] p-[6px]"
        style={{ background: dark ? '#0f141b' : '#f3f5f8' }}
      >
        <span className="h-[5px] w-[28px] rounded-sm" style={{ background: dark ? '#e9eef5' : '#121821' }} />
        <span className="h-[3px] w-[40px] rounded-full" style={{ background: dark ? '#2b3747' : '#c8d1dc' }} />
        <span className="h-[3px] w-[32px] rounded-full" style={{ background: dark ? '#2b3747' : '#c8d1dc' }} />
        <div className="mt-auto flex gap-[3px]">
          <span
            className="h-[10px] w-[19px] rounded-[2px]"
            style={{
              background: dark ? '#19212c' : '#ffffff',
              border: '1px solid ' + (dark ? '#2b3747' : '#dfe5ec'),
            }}
          />
          <span
            className="h-[10px] w-[15px] rounded-[2px]"
            style={{ background: dark ? '#6b9bff' : '#2563d9' }}
          />
        </div>
      </div>
    </div>
  );
}

export function AppearanceSection() {
  const { t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const setTheme = useAppStore((state) => state.setTheme);
  const setLocale = useAppStore((state) => state.setLocale);
  const updateSettings = useAppStore((state) => state.updateSettings);

  const themeLabel =
    settings.theme === 'dark' ? t('settings.appearance.themeDark') : t('settings.appearance.themeLight');
  const languageLabel =
    settings.locale === 'zh' ? t('settings.appearance.langZh') : t('settings.appearance.langEn');

  return (
    <SettingsSection
      id="appearance"
      icon={Monitor}
      title={t('settings.nav.appearance')}
      description={t('settings.appearance.desc')}
    >
      <SettingsCard divided={false} className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-[12.5px] font-medium text-ink">{t('settings.appearance.themeLabel')}</h3>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
              {t('settings.appearance.themeHint')}
            </p>
          </div>
          <span
            data-testid="settings-appearance-current"
            aria-live="polite"
            aria-label={t('settings.appearance.currentAria')}
            className="inline-flex flex-wrap items-center gap-1.5 text-[10.5px] font-medium text-muted"
          >
            {t('settings.appearance.current', { theme: themeLabel, language: languageLabel })}
            {settings.reduceMotion ? (
              <Badge variant="neutral" size="xs">
                {t('settings.appearance.reducedBadge')}
              </Badge>
            ) : null}
          </span>
        </div>

        <div
          role="group"
          aria-label={t('settings.appearance.themeGroupAria')}
          className="st-theme-grid mt-3"
        >
          {THEME_OPTIONS.map((option) => {
            const active = settings.theme === option.value;
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                data-testid={option.testId}
                aria-pressed={active}
                onClick={() => setTheme(option.value)}
                className={cn(
                  'group flex min-w-0 items-center gap-3 rounded-lg border p-2.5 text-left transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                  active
                    ? 'border-accent-line bg-accent-softer shadow-sm ring-1 ring-accent-line/50'
                    : 'border-line bg-surface-2/40 hover:border-line-strong hover:bg-surface-2',
                )}
              >
                <ThemeThumb theme={option.value} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Icon
                      className={cn('h-3.5 w-3.5', active ? 'text-accent' : 'text-muted')}
                      aria-hidden="true"
                    />
                    <span className="text-[12.5px] font-semibold text-ink">{t(option.labelKey)}</span>
                    {active ? (
                      <Badge variant="accent" size="xs" dot>
                        {t('settings.appearance.activeBadge')}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[10.5px] leading-snug text-muted">{t(option.descKey)}</p>
                </div>
                <span
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                    active
                      ? 'border-accent bg-accent text-accent-ink'
                      : 'border-line-strong bg-surface',
                  )}
                  aria-hidden="true"
                >
                  {active ? <Check className="h-2.5 w-2.5" strokeWidth={3.2} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard>
        <SettingRow
          label={t('settings.appearance.languageLabel')}
          description={t('settings.appearance.languageHint')}
        >
          <span className="hidden text-faint sm:inline-flex">
            <Languages className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <OptionPills
            ariaLabel={t('settings.appearance.langGroupAria')}
            value={settings.locale}
            onChange={(value) => setLocale(value)}
            options={[
              { value: 'zh', label: t('settings.appearance.langZh'), testId: 'settings-locale-zh' },
              { value: 'en', label: t('settings.appearance.langEn'), testId: 'settings-locale-en' },
            ]}
          />
        </SettingRow>
        <SettingsSwitch
          testId="settings-reduce-motion"
          checked={settings.reduceMotion}
          onChange={(checked) => updateSettings({ reduceMotion: checked })}
          label={t('settings.appearance.motionLabel')}
          description={t('settings.appearance.motionDesc')}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
