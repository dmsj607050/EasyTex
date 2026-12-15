import type { AiChatMode, AiConfigState, ModelConfigPublic } from '@shared/aiContracts';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { ChatScopeMode } from './aiHelpers';

export interface AiModelBarProps {
  configState: AiConfigState;
  activeConfig: ModelConfigPublic | null;
  demoMode: boolean;
  switching: boolean;
  modelValue: string;
  onModelChange: (value: string) => void;
  scopeMode: ChatScopeMode;
  onScopeChange: (mode: ChatScopeMode) => void;
  hasSelection: boolean;
  mode: AiChatMode;
  onClearMode: () => void;
  hasDiagnostic: boolean;
}

/**
 * Model + scope bar shown when the local AI service has at least one config or
 * a model is active. Switching to the demo option sends activeConfigId: null;
 * the demo assistant (mockAiService) is used until a config is activated again.
 */
export function AiModelBar({
  configState,
  activeConfig,
  demoMode,
  switching,
  modelValue,
  onModelChange,
  scopeMode,
  onScopeChange,
  hasSelection,
  mode,
  onClearMode,
  hasDiagnostic,
}: AiModelBarProps) {
  const { t } = useI18n();
  const literatureQa = mode === 'literature-qa';
  const scopeHint = literatureQa
    ? t('ai.scope.hint.literatureQa')
    : (scopeMode === 'selection' || scopeMode === 'paragraph') && !hasSelection
      ? t('ai.scope.hint.noSelection')
      : scopeMode === 'document'
        ? t('ai.scope.hint.document')
        : scopeMode === 'project'
          ? t('ai.scope.hint.project')
          : '';

  const providerShort = (config: ModelConfigPublic): string => {
    if (config.provider === 'eastex-test') return t('ai.modelStatus.test');
    if (config.provider === 'local-openai' || config.isLocal) return t('ai.modelStatus.local');
    return t('ai.modelStatus.real');
  };

  return (
    <div data-testid="ai-model-bar" className="shrink-0 border-b border-line/80 bg-surface/40 px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <label htmlFor="ai-model-select" className="eyebrow shrink-0">
          {t('ai.modelBar.model')}
        </label>
        <select
          id="ai-model-select"
          data-testid="ai-model-select"
          aria-label={t('ai.modelBar.model')}
          className="select-base h-7 min-w-0 flex-1 text-[11px]"
          value={modelValue}
          disabled={switching}
          onChange={(event) => onModelChange(event.target.value)}
        >
          <option value="__demo__">{t('ai.modelBar.demoOption')}</option>
          {configState.configs.map((config) => (
            <option key={config.id} value={config.id}>
              {config.name} · {providerShort(config)}
              {config.enabled ? '' : ' · ' + t('ai.modelBar.disabled')}
            </option>
          ))}
        </select>
        {switching ? <span className="text-[9.5px] text-faint">{t('ai.modelBar.switching')}</span> : null}
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <label htmlFor="ai-scope-select" className="eyebrow shrink-0">
          {t('ai.modelBar.scope')}
        </label>
        <select
          id="ai-scope-select"
          data-testid="ai-scope-select"
          aria-label={t('ai.modelBar.scope')}
          className="select-base h-7 w-[126px] text-[11px]"
          value={scopeMode}
          disabled={literatureQa}
          onChange={(event) => onScopeChange(event.target.value as ChatScopeMode)}
        >
          <option value="selection">{t('ai.scope.selection')}</option>
          <option value="paragraph">{t('ai.scope.paragraph')}</option>
          <option value="document">{t('ai.scope.document')}</option>
          <option value="project">{t('ai.scope.project')}</option>
        </select>
        {literatureQa ? (
          <Badge variant="teal" size="xs" dot>
            {t('ai.mode.literatureQa')}
          </Badge>
        ) : null}
        {mode === 'compile-assist' ? (
          <Badge variant="violet" size="xs" dot>
            {t('ai.mode.compileAssist')}
          </Badge>
        ) : null}
        {mode === 'chat' ? (
          <Badge variant="neutral" size="xs" dot>
            {t('ai.mode.chat')}
          </Badge>
        ) : null}
        {mode !== 'agent' ? (
          <button
            type="button"
            data-testid="ai-mode-clear"
            onClick={onClearMode}
            className="rounded-sm border border-line bg-surface px-1.5 py-0.5 text-[9.5px] font-medium text-muted transition-colors hover:border-accent-line hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            title={t('ai.mode.clearHint')}
          >
            {t('ai.mode.clear')}
          </button>
        ) : null}
      </div>

      {scopeHint ? (
        <div data-testid="ai-scope-hint" className={cn('mt-1 text-[9.5px] leading-snug', (scopeMode === 'selection' || scopeMode === 'paragraph') && !hasSelection && !literatureQa ? 'text-warn' : 'text-faint')}>
          {scopeHint}
        </div>
      ) : null}
      {hasDiagnostic && mode === 'compile-assist' ? (
        <div className="mt-1 truncate text-[9.5px] text-faint">{t('ai.mode.diagnosticAttached')}</div>
      ) : null}
      {activeConfig ? (
        <div className="mt-1 truncate text-[9.5px] text-faint">
          {t('ai.modelBar.currentInfo', { model: activeConfig.model, endpoint: activeConfig.endpoint })}
        </div>
      ) : null}
    </div>
  );
}
