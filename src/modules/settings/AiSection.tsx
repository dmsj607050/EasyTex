import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Eye,
  EyeOff,
  Info,
  PlugZap,
  ShieldAlert,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { useI18n } from '@/i18n';
import { Badge, Button, IconButton } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/useAppStore';
import { toastInfo } from '@/store/useToastStore';
import {
  Callout,
  SettingRow,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from './SettingsParts';
import {
  AI_PROVIDER_ORDER,
  AI_PROVIDER_PRESETS,
  formatClock,
  type AiProvider,
} from './settingsUtils';

export function AiSection() {
  const { locale, t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const ai = settings.ai;

  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ time: number } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const isDemo = ai.provider === 'eastex-demo';
  const preset = AI_PROVIDER_PRESETS[ai.provider];
  const providerLabel = (provider: AiProvider) => t('settings.ai.provider.' + provider);

  const modelOptions =
    ai.model && !preset.models.includes(ai.model) ? [ai.model, ...preset.models] : preset.models;

  const handleProviderChange = (next: AiProvider) => {
    if (next === ai.provider) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setTesting(false);
    setTestResult(null);
    setShowKey(false);
    const nextPreset = AI_PROVIDER_PRESETS[next];
    updateSettings({
      ai: { provider: next, model: nextPreset.model, endpoint: nextPreset.endpoint },
    });
  };

  const handleTest = () => {
    if (testing) return;
    setTesting(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setTesting(false);
      setTestResult({ time: Date.now() });
      toastInfo(t('settings.ai.testToast'), t('settings.ai.testToastDesc'));
    }, 700);
  };

  return (
    <SettingsSection
      id="ai"
      icon={Sparkles}
      title={t('settings.nav.ai')}
      description={t('settings.ai.desc')}
    >
      <SettingsCard>
        <SettingRow
          label={t('settings.ai.providerLabel')}
          description={t('settings.ai.providerDesc')}
          htmlFor="setting-ai-provider"
        >
          <select
            id="setting-ai-provider"
            data-testid="settings-ai-provider"
            className="select-base w-[228px] max-w-full"
            value={ai.provider}
            onChange={(event) => handleProviderChange(event.target.value as AiProvider)}
          >
            {AI_PROVIDER_ORDER.map((provider) => (
              <option key={provider} value={provider}>
                {providerLabel(provider)}
              </option>
            ))}
          </select>
        </SettingRow>

        <div
          data-testid="settings-ai-status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 bg-surface-2/40 px-4 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                isDemo ? 'bg-warn' : 'bg-faint',
              )}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="text-[11.5px] font-medium text-ink-2">
                {isDemo ? t('settings.ai.statusDemo') : t('settings.ai.statusNotConnected')}
              </div>
              <div className="text-[10px] leading-snug text-faint">
                {testResult
                  ? t('settings.ai.testResult', { time: formatClock(testResult.time, locale) })
                  : t('settings.ai.testIdle')}
              </div>
            </div>
          </div>
          <Button
            data-testid="settings-ai-test"
            size="sm"
            variant="secondary"
            icon={PlugZap}
            loading={testing}
            disabled={testing}
            onClick={handleTest}
          >
            {testing ? t('settings.ai.testing') : t('settings.ai.test')}
          </Button>
        </div>
      </SettingsCard>

      {isDemo ? (
        <Callout tone="ok" icon={Bot} title={t('settings.ai.demoStatusTitle')} testId="settings-ai-demo-status">
          <p>{t('settings.ai.demoStatusDesc')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge variant="neutral" size="xs">
              {t('settings.ai.demoModel')}
            </Badge>
            <span className="mono rounded-sm border border-line bg-surface px-1.5 py-0.5 text-[10px] text-ink-2">
              {ai.model || preset.model}
            </span>
          </div>
        </Callout>
      ) : (
        <Callout tone="warn" icon={WifiOff} testId="settings-ai-non-demo-note">
          {t('settings.ai.nonDemoNote', { provider: providerLabel(ai.provider) })}
        </Callout>
      )}

      {!isDemo ? (
        <SettingsCard>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
            <span className="eyebrow">{t('settings.ai.fieldsTitle')}</span>
            <Badge variant="neutral" size="xs" dot>
              {t('settings.ai.localOnlyBadge')}
            </Badge>
          </div>

          <SettingRow
            label={t('settings.ai.modelLabel')}
            description={t('settings.ai.modelDesc')}
            htmlFor="setting-ai-model"
          >
            {ai.provider === 'custom' ? (
              <input
                id="setting-ai-model"
                data-testid="settings-ai-model"
                className="input-base w-[220px]"
                value={ai.model}
                onChange={(event) => updateSettings({ ai: { model: event.target.value } })}
                placeholder={t('settings.ai.modelCustomPlaceholder')}
                spellCheck={false}
                autoComplete="off"
              />
            ) : (
              <select
                id="setting-ai-model"
                data-testid="settings-ai-model"
                className="select-base w-[220px] max-w-full"
                value={ai.model || preset.model}
                onChange={(event) => updateSettings({ ai: { model: event.target.value } })}
              >
                {modelOptions.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            )}
          </SettingRow>

          <SettingRow
            label={t('settings.ai.apiKeyLabel')}
            description={t('settings.ai.apiKeyDesc')}
            htmlFor="setting-ai-api-key"
          >
            <input
              id="setting-ai-api-key"
              data-testid="settings-ai-api-key"
              type={showKey ? 'text' : 'password'}
              className="input-base w-[210px]"
              value={ai.apiKey}
              onChange={(event) => updateSettings({ ai: { apiKey: event.target.value } })}
              placeholder={t('settings.ai.apiKeyPlaceholder')}
              autoComplete="off"
              spellCheck={false}
            />
            <IconButton
              label={showKey ? t('settings.ai.hideKey') : t('settings.ai.showKey')}
              icon={showKey ? EyeOff : Eye}
              data-testid="settings-ai-api-key-toggle"
              aria-pressed={showKey}
              onClick={() => setShowKey((value) => !value)}
            />
          </SettingRow>

          <SettingRow
            label={t('settings.ai.endpointLabel')}
            description={t('settings.ai.endpointDesc')}
            htmlFor="setting-ai-endpoint"
          >
            <input
              id="setting-ai-endpoint"
              data-testid="settings-ai-endpoint"
              className="input-base w-[260px] max-w-full"
              value={ai.endpoint}
              onChange={(event) => updateSettings({ ai: { endpoint: event.target.value } })}
              placeholder={t('settings.ai.endpointPlaceholder')}
              spellCheck={false}
              autoComplete="off"
            />
          </SettingRow>

          <SettingRow
            label={t('settings.ai.temperatureLabel')}
            description={t('settings.ai.temperatureDesc')}
            htmlFor="setting-ai-temperature"
          >
            <input
              id="setting-ai-temperature"
              data-testid="settings-ai-temperature"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={ai.temperature}
              onChange={(event) =>
                updateSettings({ ai: { temperature: Number(event.target.value) } })
              }
              className="st-range h-1.5 w-[150px] cursor-pointer"
              aria-valuetext={ai.temperature.toFixed(2)}
            />
            <span className="mono w-[36px] text-right text-[11.5px] font-medium tabular-nums text-ink-2">
              {ai.temperature.toFixed(2)}
            </span>
          </SettingRow>

          <SettingRow
            label={t('settings.ai.contextLabel')}
            description={t('settings.ai.contextDesc')}
            htmlFor="setting-ai-context"
          >
            <select
              id="setting-ai-context"
              data-testid="settings-ai-context-scope"
              className="select-base w-[160px]"
              value={ai.contextScope}
              onChange={(event) =>
                updateSettings({
                  ai: { contextScope: event.target.value as 'project' | 'document' | 'selection' },
                })
              }
            >
              <option value="project">{t('settings.ai.contextProject')}</option>
              <option value="document">{t('settings.ai.contextDocument')}</option>
              <option value="selection">{t('settings.ai.contextSelection')}</option>
            </select>
          </SettingRow>

          <SettingsSwitch
            testId="settings-ai-stream"
            checked={ai.stream}
            onChange={(checked) => updateSettings({ ai: { stream: checked } })}
            label={t('settings.ai.streamLabel')}
            description={t('settings.ai.streamDesc')}
          />

          <p className="flex items-start gap-1.5 px-4 py-2.5 text-[10.5px] leading-relaxed text-faint">
            <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            {t('settings.ai.keyNote')} {t('settings.ai.modelsHint')}
          </p>
        </SettingsCard>
      ) : null}

      <Callout tone="warn" icon={ShieldAlert} title={t('settings.ai.honestTitle')} testId="settings-ai-honest">
        {t('settings.ai.honestDesc')}
      </Callout>
    </SettingsSection>
  );
}
