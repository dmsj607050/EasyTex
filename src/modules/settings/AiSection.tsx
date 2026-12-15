import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eraser,
  Info,
  KeyRound,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AiConfigState,
  AiProviderPreset,
  AiTestConnectionResponse,
  ModelConfig,
  ModelConfigPublic,
  ModelProviderId,
} from '@shared/aiContracts';
import { useI18n } from '@/i18n';
import { Badge, Button, IconButton } from '@/components/ui';
import { cn } from '@/lib/cn';
import { toastError, toastInfo, toastSuccess } from '@/store/useToastStore';
import { clearAiKey, getAiConfig, setAiKey, testAiConnection, updateAiConfig } from '@/services/aiClient';
import { LocalServiceError } from '@/services/localServiceClient';
import { aiErrorKey, classifyAiError } from '@/components/ai/aiHelpers';
import {
  Callout,
  SettingRow,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from './SettingsParts';
import {
  AI_SERVER_PROVIDER_ORDER,
  aiServerProviderLabelKey,
  aiServerProviderView,
  createAiConfigDraft,
  editAiConfigDraft,
  formatClock,
  normalizeAiConfigDraft,
  toModelConfig,
  toModelConfigs,
} from './settingsUtils';

/* ========================================================================== */
/* Small helpers                                                              */
/* ========================================================================== */

type BusyKind = 'loading' | 'save' | 'activate' | 'remove' | 'key-save' | 'key-clear' | 'test' | 'demo' | 'reload';

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampDraftNumbers(draft: ModelConfig): ModelConfig {
  return {
    ...draft,
    temperature: clampNumber(Number(draft.temperature), 0, 2, 0.2),
    maxTokens: Math.round(clampNumber(Number(draft.maxTokens), 64, 32000, 2048)),
    contextWindow: Math.round(clampNumber(Number(draft.contextWindow), 1024, 1000000, 128000)),
    timeoutMs: Math.round(clampNumber(Number(draft.timeoutMs), 3000, 180000, 60000)),
  };
}

function providerBadge(provider: ModelProviderId, t: (key: string) => string): { label: string; variant: 'ok' | 'info' | 'violet' | 'warn' } {
  if (provider === 'eastex-test') return { label: t('settings.ai.studio.badge.test'), variant: 'violet' };
  if (provider === 'local-openai') return { label: t('settings.ai.studio.badge.local'), variant: 'info' };
  return { label: t('settings.ai.studio.badge.real'), variant: 'ok' };
}

function defaultProviderName(provider: ModelProviderId, providers: AiProviderPreset[] | undefined, locale: 'zh' | 'en', t: (key: string) => string): string {
  const preset = providers?.find((item) => item.id === provider);
  if (preset) return locale === 'en' ? preset.labelEn : preset.label;
  return t(aiServerProviderLabelKey(provider));
}

/** Localize server-provided key labels (the service reports zh hints). */
function localizeKeyLabel(label: string, locale: 'zh' | 'en'): string {
  if (locale !== 'en') return label;
  if (label.startsWith('环境变量 ')) return 'environment variable ' + label.slice(5);
  if (label === '会话内存') return 'session memory';
  if (label.startsWith('无需密钥')) return label.includes('测试') ? 'No key needed (test provider)' : 'No key needed (local model)';
  return label;
}

function keyStatusFor(
  config: ModelConfigPublic | null | undefined,
  provider: ModelProviderId,
  requiresKey: boolean,
  t: (key: string, vars?: Record<string, string | number>) => string,
  locale: 'zh' | 'en' = 'zh',
): { tone: 'ok' | 'info' | 'neutral' | 'warn'; label: string; detail: string } {
  if (config?.apiKeyConfigured) {
    if (config.apiKeySource === 'env') {
      return {
        tone: 'info',
        label: t('settings.ai.studio.key.configuredEnv', {
          label: localizeKeyLabel(config.apiKeyLabel || t('settings.ai.studio.key.envFallback'), locale),
        }),
        detail: t('settings.ai.studio.key.envDetail'),
      };
    }
    return {
      tone: 'ok',
      label: t('settings.ai.studio.key.configuredSession'),
      detail: t('settings.ai.studio.key.sessionDetail'),
    };
  }
  if (config?.apiKeySource === 'none' && config.apiKeyLabel) {
    // Server explains why no key is needed (test provider / local model).
    return { tone: 'neutral', label: localizeKeyLabel(config.apiKeyLabel, locale), detail: t('settings.ai.studio.key.noKeyDetail') };
  }
  if (!requiresKey) {
    return {
      tone: 'neutral',
      label: provider === 'eastex-test' ? t('settings.ai.studio.key.testNoKey') : t('settings.ai.studio.key.localNoKey'),
      detail: t('settings.ai.studio.key.noKeyDetail'),
    };
  }
  return { tone: 'warn', label: t('settings.ai.studio.key.missing'), detail: t('settings.ai.studio.key.missingDetail') };
}

function modelSuggestions(provider: ModelProviderId): string[] {
  switch (provider) {
    case 'openai-compatible':
      return ['gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'deepseek-chat', 'deepseek-reasoner'];
    case 'anthropic':
      return ['claude-sonnet-4-20250514', 'claude-opus-4-1', 'claude-haiku-4-5'];
    case 'local-openai':
      return ['qwen2.5:7b', 'llama3.1:8b', 'deepseek-r1:14b'];
    case 'eastex-test':
      return ['eastex-test'];
    default:
      return [];
  }
}

/* ========================================================================== */
/* Component                                                                  */
/* ========================================================================== */

export function AiSection() {
  const { locale, t } = useI18n();
  const [configState, setConfigState] = useState<AiConfigState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ModelConfig>(() => createAiConfigDraft('eastex-test'));
  const [draftIsNew, setDraftIsNew] = useState(true);
  const [nameTouched, setNameTouched] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [testResult, setTestResult] = useState<AiTestConnectionResponse | null>(null);
  const [testError, setTestError] = useState<{ code: string; message: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);

  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const selectedPublic = useMemo(
    () => (!draftIsNew && selectedId ? configState?.configs.find((item) => item.id === selectedId) ?? null : null),
    [configState, draftIsNew, selectedId],
  );
  const activeConfig = useMemo(
    () => (configState?.activeConfigId ? configState.configs.find((item) => item.id === configState.activeConfigId) ?? null : null),
    [configState],
  );
  const isActiveSelected = Boolean(selectedPublic && configState?.activeConfigId === selectedPublic.id && selectedPublic.enabled);
  const demoActive = !configState || configState.demoMode || !activeConfig || activeConfig.enabled === false;
  const providerView = aiServerProviderView(draft.provider, configState?.providers, locale);
  const keyStatus = keyStatusFor(selectedPublic, draft.provider, providerView.requiresKey, t, locale);
  const busyAny = busy !== null;
  const selectedConfigForView = selectedPublic;
  const isTestProvider = draft.provider === 'eastex-test';
  const isLocalProvider = draft.provider === 'local-openai';

  const applyState = useCallback((state: AiConfigState) => {
    setConfigState(state);
    setLoadError(null);
  }, []);

  const announceConfigChanged = useCallback(() => {
    try {
      window.dispatchEvent(new CustomEvent('eastex:ai-config-changed'));
    } catch {
      /* ignore */
    }
  }, []);

  const selectConfig = useCallback((config: ModelConfigPublic) => {
    setSelectedId(config.id);
    setDraft(editAiConfigDraft(config));
    setDraftIsNew(false);
    setNameTouched(false);
    setKeyDraft('');
    setKeyError(null);
    setActionError(null);
    setTestResult(null);
    setTestError(null);
  }, []);

  const selectDefaultFromState = useCallback((state: AiConfigState, preferredId?: string | null) => {
    const preferred = preferredId ? state.configs.find((item) => item.id === preferredId) : undefined;
    const target = preferred ?? (state.activeConfigId ? state.configs.find((item) => item.id === state.activeConfigId) : undefined) ?? state.configs[0];
    if (target) {
      selectConfig(target);
      return;
    }
    setSelectedId(null);
    setDraft(createAiConfigDraft('eastex-test', { providers: state.providers, existingIds: [] }));
    setDraftIsNew(true);
    setNameTouched(false);
    setKeyDraft('');
    setKeyError(null);
    setActionError(null);
    setTestResult(null);
    setTestError(null);
  }, [selectConfig]);

  const loadConfig = useCallback(
    async (options?: { silent?: boolean; keepSelection?: boolean }) => {
      if (!options?.silent) setLoading(true);
      setBusy((prev) => prev ?? 'reload');
      try {
        const state = await getAiConfig();
        applyState(state);
        if (options?.keepSelection) {
          const keepId = selectedIdRef.current;
          const existing = keepId ? state.configs.find((item) => item.id === keepId) : undefined;
          if (existing) {
            // Refresh key metadata without discarding unsaved edits.
            setSelectedId(existing.id);
          } else {
            selectDefaultFromState(state, null);
          }
        } else {
          selectDefaultFromState(state, selectedIdRef.current);
        }
      } catch (error) {
        setConfigState(null);
        setLoadError(classifyAiError(error).message);
      } finally {
        setLoading(false);
        setBusy((prev) => (prev === 'reload' ? null : prev));
      }
    },
    [applyState, selectDefaultFromState],
  );

  useEffect(() => {
    void loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patchDraft = useCallback((patch: Partial<ModelConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setActionError(null);
    setTestResult(null);
    setTestError(null);
  }, []);

  const handleReload = () => {
    if (busyAny) return;
    void loadConfig({ keepSelection: false });
  };

  const handleAdd = () => {
    if (!configState || busyAny) return;
    setSelectedId(null);
    setDraft(createAiConfigDraft('eastex-test', { providers: configState.providers, existingIds: configState.configs.map((item) => item.id) }));
    setDraftIsNew(true);
    setNameTouched(false);
    setKeyDraft('');
    setKeyError(null);
    setActionError(null);
    setTestResult(null);
    setTestError(null);
  };

  const handleProviderChange = (next: ModelProviderId) => {
    if (!AI_SERVER_PROVIDER_ORDER.includes(next)) return;
    const view = aiServerProviderView(next, configState?.providers, locale);
    setDraft((prev) => ({
      ...prev,
      provider: next,
      endpoint: view.defaultEndpoint,
      model: view.defaultModel,
      isLocal: view.isLocal,
      ...(!nameTouched ? { name: defaultProviderName(next, configState?.providers, locale, t) } : {}),
      ...(next === 'anthropic' ? { apiVersion: prev.apiVersion || '2023-06-01' } : {}),
    }));
    setActionError(null);
    setTestResult(null);
    setTestError(null);
  };

  const applyQuickPreset = (preset: 'openai' | 'deepseek' | 'ollama') => {
    if (preset === 'openai') {
      setDraft((prev) => ({
        ...prev,
        provider: 'openai-compatible',
        endpoint: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        isLocal: false,
        ...(!nameTouched ? { name: defaultProviderName('openai-compatible', configState?.providers, locale, t) } : {}),
      }));
    } else if (preset === 'deepseek') {
      setDraft((prev) => ({
        ...prev,
        provider: 'openai-compatible',
        endpoint: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        isLocal: false,
        ...(!nameTouched ? { name: 'DeepSeek' } : {}),
      }));
    } else {
      const view = aiServerProviderView('local-openai', configState?.providers, locale);
      setDraft((prev) => ({
        ...prev,
        provider: 'local-openai',
        endpoint: view.defaultEndpoint,
        model: view.defaultModel,
        isLocal: true,
        ...(!nameTouched ? { name: defaultProviderName('local-openai', configState?.providers, locale, t) } : {}),
      }));
    }
    setActionError(null);
    setTestResult(null);
    setTestError(null);
  };

  /**
   * Persist the current draft (create or update). Returns the saved public
   * config, or null on validation / server failure. Never sends an API key.
   */
  const persistDraft = useCallback(async (): Promise<ModelConfigPublic | null> => {
    if (!configState) {
      setActionError(t('settings.ai.studio.error.serviceUnavailable'));
      return null;
    }
    const normalized = clampDraftNumbers(draft);
    const name = normalized.name.trim();
    if (!name) {
      setActionError(t('settings.ai.studio.error.nameRequired'));
      return null;
    }
    const model = normalized.model.trim();
    if (!model) {
      setActionError(t('settings.ai.studio.error.modelRequired'));
      return null;
    }
    const view = aiServerProviderView(normalized.provider, configState.providers, locale);
    const endpoint = normalized.endpoint.trim() || view.defaultEndpoint;
    if (!endpoint) {
      setActionError(t('settings.ai.studio.error.endpointRequired'));
      return null;
    }
    const now = new Date().toISOString();
    const configToSave: ModelConfig = {
      ...normalized,
      name,
      model,
      endpoint,
      isLocal: view.isLocal,
      updatedAt: now,
      ...(draftIsNew ? { id: draft.id, createdAt: draft.createdAt || now } : { id: draft.id, createdAt: draft.createdAt || now }),
    };
    const existing = configState.configs.map(toModelConfig);
    const index = existing.findIndex((item) => item.id === configToSave.id);
    const nextConfigs = index >= 0 ? existing.map((item, i) => (i === index ? configToSave : item)) : [...existing, configToSave];
    const nextIds = new Set(nextConfigs.map((item) => item.id));
    const activeId = configState.activeConfigId && nextIds.has(configState.activeConfigId) ? configState.activeConfigId : null;
    try {
      setActionError(null);
      const nextState = await updateAiConfig({ configs: nextConfigs, activeConfigId: activeId });
      applyState(nextState);
      announceConfigChanged();
      const saved = nextState.configs.find((item) => item.id === configToSave.id) ?? null;
      if (saved) {
        setSelectedId(saved.id);
        selectedIdRef.current = saved.id;
        setDraft(editAiConfigDraft(saved));
        setDraftIsNew(false);
        setNameTouched(false);
      }
      return saved;
    } catch (error) {
      const message = classifyAiError(error).message;
      setActionError(message);
      toastError(t('settings.ai.studio.error.saveFailed'), message);
      return null;
    }
  }, [announceConfigChanged, applyState, configState, draft, draftIsNew, locale, t]);

  const handleSave = async (): Promise<void> => {
    if (busyAny || !configState) return;
    setBusy('save');
    try {
      const wasNew = draftIsNew || !configState.configs.some((item) => item.id === draft.id);
      const saved = await persistDraft();
      if (saved) {
        const activeNow = configState.activeConfigId === saved.id && saved.enabled;
        toastSuccess(
          wasNew ? t('settings.ai.studio.toast.created') : t('settings.ai.studio.toast.saved'),
          activeNow ? t('settings.ai.studio.toast.savedActiveDesc', { name: saved.name }) : t('settings.ai.studio.toast.savedDesc', { name: saved.name }),
        );
      }
    } finally {
      setBusy(null);
    }
  };

  const handleActivate = async (configId: string): Promise<void> => {
    if (busyAny || !configState) return;
    const target = configState.configs.find((item) => item.id === configId);
    if (!target) return;
    setBusy('activate');
    setActionError(null);
    try {
      const configs = configState.configs.map((item) => {
        const base = toModelConfig(item);
        return item.id === configId ? { ...base, enabled: true } : base;
      });
      const nextState = await updateAiConfig({ configs, activeConfigId: configId });
      applyState(nextState);
      announceConfigChanged();
      const saved = nextState.configs.find((item) => item.id === configId) ?? null;
      if (saved) {
        setSelectedId(saved.id);
        selectedIdRef.current = saved.id;
        setDraft(editAiConfigDraft(saved));
        setDraftIsNew(false);
        setNameTouched(false);
        setKeyDraft('');
      }
      setActionError(null);
      setTestResult(null);
      setTestError(null);
      toastSuccess(t('settings.ai.studio.toast.activated'), t('settings.ai.studio.toast.activatedDesc', { name: target.name }));
    } catch (error) {
      const message = classifyAiError(error).message;
      setActionError(message);
      toastError(t('settings.ai.studio.error.activateFailed'), message);
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async (configId: string): Promise<void> => {
    if (busyAny || !configState) return;
    const target = configState.configs.find((item) => item.id === configId);
    if (!target) return;
    setBusy('remove');
    setActionError(null);
    try {
      const remaining = configState.configs.filter((item) => item.id !== configId).map(toModelConfig);
      const remainingIds = new Set(remaining.map((item) => item.id));
      const activeId = configState.activeConfigId && remainingIds.has(configState.activeConfigId) ? configState.activeConfigId : null;
      const nextState = await updateAiConfig({ configs: remaining, activeConfigId: activeId });
      applyState(nextState);
      announceConfigChanged();
      toastInfo(t('settings.ai.studio.toast.removed'), t('settings.ai.studio.toast.removedDesc', { name: target.name }));
      const wasSelected = selectedIdRef.current === configId;
      if (wasSelected || !nextState.configs.some((item) => item.id === selectedIdRef.current)) {
        selectDefaultFromState(nextState, null);
      }
      if (nextState.configs.length === 0) {
        setKeyDraft('');
        setTestResult(null);
        setTestError(null);
      }
    } catch (error) {
      const message = classifyAiError(error).message;
      setActionError(message);
      toastError(t('settings.ai.studio.error.removeFailed'), message);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveKey = async (): Promise<void> => {
    if (busyAny || !configState) return;
    const apiKey = keyDraft.trim();
    if (!apiKey) {
      setKeyError(t('settings.ai.studio.error.keyRequired'));
      return;
    }
    setBusy('key-save');
    setKeyError(null);
    setActionError(null);
    try {
      let targetId = selectedPublic?.id ?? null;
      if (!targetId || draftIsNew) {
        const saved = await persistDraft();
        if (!saved) return;
        targetId = saved.id;
      }
      const nextState = await setAiKey({ configId: targetId, apiKey });
      applyState(nextState);
      announceConfigChanged();
      setKeyDraft('');
      const updated = nextState.configs.find((item) => item.id === targetId) ?? null;
      if (updated && selectedIdRef.current === targetId) {
        setDraft(editAiConfigDraft(updated));
        setDraftIsNew(false);
      }
      if ((updated?.provider ?? draft.provider) === 'eastex-test') {
        // The deterministic test provider never uses a key; the server treats the call as a no-op.
        toastInfo(t('settings.ai.studio.toast.keyNotNeeded'), t('settings.ai.studio.toast.keyNotNeededDesc'));
      } else {
        toastSuccess(t('settings.ai.studio.toast.keySaved'), t('settings.ai.studio.toast.keySavedDesc'));
      }
    } catch (error) {
      const message = classifyAiError(error).message;
      setKeyError(message);
      toastError(t('settings.ai.studio.error.keySaveFailed'), message);
    } finally {
      setBusy(null);
    }
  };

  const handleClearKey = async (): Promise<void> => {
    if (busyAny || !configState) return;
    setKeyError(null);
    if (!selectedPublic || draftIsNew) {
      setKeyDraft('');
      return;
    }
    setBusy('key-clear');
    try {
      const nextState = await clearAiKey(selectedPublic.id);
      applyState(nextState);
      announceConfigChanged();
      setKeyDraft('');
      const updated = nextState.configs.find((item) => item.id === selectedPublic.id) ?? null;
      if (updated) setDraft(editAiConfigDraft(updated));
      toastInfo(t('settings.ai.studio.toast.keyCleared'), t('settings.ai.studio.toast.keyClearedDesc'));
    } catch (error) {
      const message = classifyAiError(error).message;
      setKeyError(message);
      toastError(t('settings.ai.studio.error.keyClearFailed'), message);
    } finally {
      setBusy(null);
    }
  };

  const handleUseDemo = async (): Promise<void> => {
    if (busyAny || !configState) return;
    setBusy('demo');
    setActionError(null);
    try {
      const nextState = await updateAiConfig({ configs: toModelConfigs(configState.configs), activeConfigId: null });
      applyState(nextState);
      announceConfigChanged();
      setTestResult(null);
      setTestError(null);
      toastInfo(t('settings.ai.studio.toast.demo'), t('settings.ai.studio.toast.demoDesc'));
    } catch (error) {
      const message = classifyAiError(error).message;
      setActionError(message);
      toastError(t('settings.ai.studio.error.demoFailed'), message);
    } finally {
      setBusy(null);
    }
  };

  const handleTest = async (): Promise<void> => {
    if (busyAny || !configState) return;
    setBusy('test');
    setTestResult(null);
    setTestError(null);
    setActionError(null);
    try {
      const normalized = normalizeAiConfigDraft(clampDraftNumbers(draft), configState.providers, locale);
      const request = {
        ...(selectedPublic ? { configId: selectedPublic.id } : {}),
        config: normalized,
        ...(keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
      };
      const result = await testAiConnection(request);
      setTestResult(result);
    } catch (error) {
      const classified = classifyAiError(error);
      setTestError({ code: String(classified.code ?? 'unknown'), message: classified.message });
    } finally {
      setBusy(null);
    }
  };

  /* ----------------------------- derived UI ----------------------------- */

  const statusView = useMemo(() => {
    if (loading) {
      return { tone: 'loading' as const, title: t('settings.ai.studio.status.loading'), subtitle: t('settings.ai.studio.status.loadingHint') };
    }
    if (!configState || loadError) {
      return {
        tone: 'error' as const,
        title: t('settings.ai.studio.status.unavailable'),
        subtitle: loadError || t('settings.ai.studio.status.unavailableHint'),
      };
    }
    if (demoActive) {
      return {
        tone: 'demo' as const,
        title: t('settings.ai.studio.status.demo'),
        subtitle: configState.configs.length
          ? t('settings.ai.studio.status.demoWithConfigs', { count: configState.configs.length })
          : t('settings.ai.studio.status.demoNoConfigs'),
      };
    }
    return {
      tone: 'active' as const,
      title: t('settings.ai.studio.status.active', { name: activeConfig?.name ?? '' }),
      subtitle: activeConfig
        ? t('settings.ai.studio.status.activeDetail', {
            provider: t(aiServerProviderLabelKey(activeConfig.provider)),
            model: activeConfig.model,
            endpoint: activeConfig.endpoint,
          })
        : '',
    };
  }, [activeConfig, configState, demoActive, loadError, loading, t]);

  const statusAccent = statusView.tone === 'active' ? 'bg-ok' : statusView.tone === 'demo' ? 'bg-warn' : statusView.tone === 'error' ? 'bg-danger' : 'bg-faint';
  const activeBadge = activeConfig ? providerBadge(activeConfig.provider, t) : null;
  const selectedKeyConfigured = Boolean(selectedConfigForView?.apiKeyConfigured);
  const canTest = Boolean(configState) && Boolean(draft) && !loading && !busyAny;
  const canEdit = Boolean(configState) && !loading;
  const testTime = testResult ? formatClock(Date.parse(testResult.testedAt || new Date().toISOString()), locale) : null;

  return (
    <SettingsSection
      id="ai"
      icon={Sparkles}
      title={t('settings.nav.ai')}
      description={t('settings.ai.studio.desc')}
    >
      {/* ---------------- Status bar + connection test ---------------- */}
      <SettingsCard>
        <div
          data-testid="settings-ai-status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className={cn('h-2 w-2 shrink-0 rounded-full', statusAccent, loading && 'animate-pulse-soft')} aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-medium text-ink">{statusView.title}</span>
                {!loading && configState ? (
                  demoActive ? (
                    <Badge variant="warn" size="xs" dot>{t('settings.ai.studio.status.demoBadge')}</Badge>
                  ) : activeBadge ? (
                    <Badge variant={activeBadge.variant} size="xs" dot>{activeBadge.label}</Badge>
                  ) : null
                ) : null}
              </div>
              <div className="mt-0.5 max-w-[62ch] text-[10.5px] leading-snug text-faint">{statusView.subtitle}</div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {!loading && configState && !demoActive ? (
              <Button
                data-testid="settings-ai-use-demo"
                size="sm"
                variant="ghost"
                icon={Bot}
                disabled={busyAny}
                onClick={() => void handleUseDemo()}
                title={t('settings.ai.studio.status.useDemoHint')}
              >
                {t('settings.ai.studio.status.useDemo')}
              </Button>
            ) : null}
            {!loading && !configState ? (
              <Button
                data-testid="settings-ai-reload"
                size="sm"
                variant="secondary"
                icon={RefreshCw}
                loading={busy === 'reload'}
                onClick={handleReload}
              >
                {t('settings.ai.studio.status.retry')}
              </Button>
            ) : null}
            <Button
              data-testid="settings-ai-test"
              size="sm"
              variant="secondary"
              icon={PlugZap}
              loading={busy === 'test'}
              disabled={!canTest && busy !== 'test'}
              onClick={() => void handleTest()}
              title={t('settings.ai.studio.status.testHint')}
            >
              {busy === 'test' ? t('settings.ai.studio.status.testing') : t('settings.ai.studio.status.test')}
            </Button>
          </div>
        </div>

        {/* Test result (persistent so E2E/aria can observe state transitions) */}
        <div
          data-testid="settings-ai-test-result"
          aria-live="polite"
          data-state={testError ? 'error' : testResult ? (testResult.ok ? 'ok' : 'failed') : 'idle'}
          data-test-mode={testResult?.testMode ?? ''}
          className={cn(
            'px-4 py-2.5 text-[11px] leading-relaxed',
            testError || (testResult && !testResult.ok)
              ? 'bg-danger-soft/50'
              : testResult?.ok
                ? 'bg-ok-soft/50'
                : 'bg-surface-2/30',
          )}
        >
          {testError ? (
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
              <div className="min-w-0">
                <div className="font-medium text-ink">
                  {t('settings.ai.studio.test.failedTitle')} · {t(aiErrorKey(testError.code))}
                </div>
                <div className="mt-0.5 break-words text-muted">{testError.message}</div>
                <div className="mt-0.5 text-[10px] text-faint">{t('settings.ai.studio.test.requestErrorHint')}</div>
              </div>
            </div>
          ) : testResult ? (
            <div className="flex items-start gap-2">
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
              ) : (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={cn('font-medium', testResult.ok ? 'text-ink' : 'text-danger')}>
                    {testResult.ok ? t('settings.ai.studio.test.okTitle') : t('settings.ai.studio.test.failedTitle')}
                  </span>
                  {testResult.error ? (
                    <Badge variant="danger" size="xs">{t(aiErrorKey(testResult.error.code))}</Badge>
                  ) : null}
                  <Badge variant={testResult.testMode === 'test-provider' ? 'violet' : 'info'} size="xs">
                    {testResult.testMode === 'test-provider' ? t('settings.ai.studio.test.modeTest') : t('settings.ai.studio.test.modeHttp')}
                  </Badge>
                  <Badge variant="neutral" size="xs">{t('settings.ai.studio.test.latency', { ms: testResult.latencyMs })}</Badge>
                  <span className="mono text-[10px] text-faint">{testResult.model}</span>
                </div>
                <div className="mt-0.5 break-words text-muted">{testResult.message}</div>
                {testResult.error && testResult.error.message && testResult.error.message !== testResult.message ? (
                  <div className="mt-0.5 break-words text-[10.5px] text-danger">{testResult.error.message}</div>
                ) : null}
                {testTime ? (
                  <div className="mt-0.5 text-[10px] text-faint">
                    {t('settings.ai.studio.test.testedAt', { time: testTime, provider: testResult.provider })}
                    {testResult.testMode === 'test-provider' ? ' · ' + t('settings.ai.studio.test.noNetworkNote') : ''}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-[10.5px] text-faint">
              <Info className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
              {t('settings.ai.studio.test.idle')}
            </div>
          )}
        </div>

        {actionError ? (
          <div
            data-testid="settings-ai-action-error"
            role="alert"
            className="flex items-start gap-2 bg-danger-soft/50 px-4 py-2.5 text-[11px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{actionError}</span>
            <button
              type="button"
              aria-label={t('settings.ai.studio.error.dismiss')}
              className="ml-auto shrink-0 rounded-sm p-0.5 hover:bg-danger/10"
              onClick={() => setActionError(null)}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </SettingsCard>

      {/* ---------------- Demo fallback note ---------------- */}
      {!loading && demoActive ? (
        <Callout
          tone={configState ? 'ok' : 'warn'}
          icon={configState ? Bot : WifiOff}
          title={configState ? t('settings.ai.studio.demoNote.title') : t('settings.ai.studio.demoNote.unavailableTitle')}
          testId="settings-ai-demo-note"
        >
          <p>{configState ? t('settings.ai.studio.demoNote.body') : t('settings.ai.studio.demoNote.unavailableBody')}</p>
          {configState && configState.configs.length > 0 ? (
            <p className="mt-1 text-[10.5px] text-muted">{t('settings.ai.studio.demoNote.hasConfigsHint')}</p>
          ) : null}
        </Callout>
      ) : null}

      {/* ---------------- Config list ---------------- */}
      <SettingsCard>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span className="eyebrow">{t('settings.ai.studio.configs.title')}</span>
              {configState ? (
                <Badge variant="neutral" size="xs">{t('settings.ai.studio.configs.count', { count: configState.configs.length })}</Badge>
              ) : null}
            </div>
            <p className="mt-0.5 max-w-[62ch] text-[10.5px] leading-snug text-faint">{t('settings.ai.studio.configs.hint')}</p>
          </div>
          <Button
            data-testid="settings-ai-add"
            size="sm"
            variant="secondary"
            icon={Plus}
            disabled={!canEdit || busyAny}
            onClick={handleAdd}
          >
            {t('settings.ai.studio.configs.add')}
          </Button>
        </div>

        <div data-testid="settings-ai-config-list" className="space-y-1.5 p-2.5">
          {loading ? (
            <div className="space-y-1.5" data-testid="settings-ai-config-loading">
              {[0, 1].map((index) => (
                <div key={index} className="h-[52px] animate-pulse-soft rounded-lg border border-line bg-surface-2/40" />
              ))}
            </div>
          ) : loadError ? (
            <div data-testid="settings-ai-load-error" className="rounded-lg border border-danger/30 bg-danger-soft/40 px-3 py-2.5 text-[11px] leading-relaxed text-ink-2">
              <div className="flex items-center gap-1.5 font-medium text-danger">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                {t('settings.ai.studio.error.loadFailed')}
              </div>
              <div className="mt-0.5 break-words text-muted">{loadError}</div>
              <div className="mt-1 text-[10.5px] text-faint">{t('settings.ai.studio.error.loadHint')}</div>
            </div>
          ) : configState && configState.configs.length === 0 ? (
            <div
              data-testid="settings-ai-config-empty"
              className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-line px-4 py-5 text-center"
            >
              <Bot className="h-4 w-4 text-faint" aria-hidden="true" />
              <div className="text-[11.5px] font-medium text-ink-2">{t('settings.ai.studio.configs.emptyTitle')}</div>
              <div className="max-w-[52ch] text-[10.5px] leading-snug text-muted">{t('settings.ai.studio.configs.emptyDesc')}</div>
            </div>
          ) : (
            configState?.configs.map((config) => {
              const selected = !draftIsNew && selectedId === config.id;
              const active = configState.activeConfigId === config.id && config.enabled;
              const badge = providerBadge(config.provider, t);
              const key = keyStatusFor(config, config.provider, providerView.requiresKey, t, locale);
              return (
                <div
                  key={config.id}
                  data-testid={'settings-ai-config-item-' + config.id}
                  data-active={active ? 'true' : 'false'}
                  data-selected={selected ? 'true' : 'false'}
                  className={cn(
                    'flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors sm:flex-nowrap',
                    selected ? 'border-accent-line bg-accent-soft/50' : 'border-line bg-surface/50 hover:border-line-strong',
                    !config.enabled && 'opacity-70',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => selectConfig(config)}
                    aria-pressed={selected}
                    className="min-w-0 flex-1 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12px] font-medium text-ink">{config.name}</span>
                      {active ? <Badge variant="ok" size="xs" dot>{t('settings.ai.studio.configs.activeBadge')}</Badge> : null}
                      <Badge variant={badge.variant} size="xs">{badge.label}</Badge>
                      {!config.enabled ? <Badge variant="neutral" size="xs">{t('settings.ai.studio.configs.disabledBadge')}</Badge> : null}
                    </span>
                    <span className="mt-0.5 block truncate text-[10.5px] text-muted">
                      {config.model} · {config.endpoint}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                      <span>{t('settings.ai.studio.configs.keyPrefix')}</span>
                      <span className={cn(key.tone === 'warn' ? 'text-warn' : key.tone === 'ok' ? 'text-ok' : key.tone === 'info' ? 'text-info' : 'text-faint')}>
                        {key.label}
                      </span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      data-testid={'settings-ai-config-row-activate-' + config.id}
                      size="xs"
                      variant={active ? 'subtle' : 'outline'}
                      icon={Power}
                      disabled={!canEdit || busyAny}
                      onClick={() => void handleActivate(config.id)}
                      aria-label={t('settings.ai.studio.configs.rowActivateAria', { name: config.name })}
                    >
                      {active ? t('settings.ai.studio.configs.inUse') : t('settings.ai.studio.configs.activate')}
                    </Button>
                    <IconButton
                      data-testid={'settings-ai-config-row-remove-' + config.id}
                      label={t('settings.ai.studio.configs.rowRemoveAria', { name: config.name })}
                      icon={Trash2}
                      size="sm"
                      disabled={!canEdit || busyAny}
                      onClick={() => void handleRemove(config.id)}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </SettingsCard>

      {/* ---------------- Config editor ---------------- */}
      <SettingsCard>
        <div data-testid="settings-ai-config-editor" data-new={draftIsNew ? 'true' : 'false'} data-config-id={draft.id}>
          <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="eyebrow">{draftIsNew ? t('settings.ai.studio.editor.newTitle') : t('settings.ai.studio.editor.editTitle')}</span>
                {draftIsNew ? <Badge variant="info" size="xs">{t('settings.ai.studio.editor.unsavedBadge')}</Badge> : null}
                {isActiveSelected ? <Badge variant="ok" size="xs" dot>{t('settings.ai.studio.configs.activeBadge')}</Badge> : null}
                {isTestProvider ? <Badge variant="violet" size="xs">{t('settings.ai.studio.editor.testBadge')}</Badge> : null}
              </div>
              <p className="mt-0.5 max-w-[62ch] text-[10.5px] leading-snug text-faint">{t('settings.ai.studio.editor.hint')}</p>
            </div>
            {selectedPublic ? (
              <div className="text-right text-[10px] leading-snug text-faint">
                <div className="mono">{selectedPublic.id}</div>
                <div>{t('settings.ai.studio.editor.updatedAt', { time: formatClock(Date.parse(selectedPublic.updatedAt || selectedPublic.createdAt || new Date().toISOString()), locale) })}</div>
              </div>
            ) : null}
          </div>

          {/* Provider */}
          <SettingRow
            label={t('settings.ai.studio.editor.providerLabel')}
            description={t('settings.ai.studio.editor.providerDesc')}
            htmlFor="setting-ai-config-provider"
          >
            <div data-testid="settings-ai-provider" className="flex w-full flex-col items-end gap-1.5">
              <select
                id="setting-ai-config-provider"
                data-testid="settings-ai-config-provider"
                className="select-base w-[280px] max-w-full"
                value={draft.provider}
                disabled={!canEdit || busyAny}
                onChange={(event) => handleProviderChange(event.target.value as ModelProviderId)}
              >
                {AI_SERVER_PROVIDER_ORDER.map((provider) => (
                  <option key={provider} value={provider}>
                    {t(aiServerProviderLabelKey(provider))}
                  </option>
                ))}
              </select>
              {draft.provider === 'openai-compatible' ? (
                <div className="flex flex-wrap items-center justify-end gap-1 text-[10px] text-faint">
                  <span>{t('settings.ai.studio.editor.presetsLabel')}</span>
                  <button
                    type="button"
                    data-testid="settings-ai-preset-openai"
                    disabled={!canEdit || busyAny}
                    onClick={() => applyQuickPreset('openai')}
                    className="rounded-sm border border-line bg-surface px-1.5 py-0.5 font-medium text-ink-2 transition-colors hover:border-accent-line hover:text-accent disabled:opacity-50"
                  >
                    OpenAI
                  </button>
                  <button
                    type="button"
                    data-testid="settings-ai-preset-deepseek"
                    disabled={!canEdit || busyAny}
                    onClick={() => applyQuickPreset('deepseek')}
                    className="rounded-sm border border-line bg-surface px-1.5 py-0.5 font-medium text-ink-2 transition-colors hover:border-accent-line hover:text-accent disabled:opacity-50"
                  >
                    DeepSeek
                  </button>
                </div>
              ) : null}
              {isLocalProvider ? (
                <div className="flex flex-wrap items-center justify-end gap-1 text-[10px] text-faint">
                  <span>{t('settings.ai.studio.editor.presetsLabel')}</span>
                  <button
                    type="button"
                    data-testid="settings-ai-preset-ollama"
                    disabled={!canEdit || busyAny}
                    onClick={() => applyQuickPreset('ollama')}
                    className="rounded-sm border border-line bg-surface px-1.5 py-0.5 font-medium text-ink-2 transition-colors hover:border-accent-line hover:text-accent disabled:opacity-50"
                  >
                    Ollama
                  </button>
                </div>
              ) : null}
              <p className="max-w-[46ch] text-right text-[10px] leading-snug text-faint">
                {t(aiServerProviderLabelKey(draft.provider) + '.desc')}
              </p>
            </div>
          </SettingRow>

          {/* Name */}
          <SettingRow
            label={t('settings.ai.studio.editor.nameLabel')}
            description={t('settings.ai.studio.editor.nameDesc')}
            htmlFor="setting-ai-config-name"
          >
            <input
              id="setting-ai-config-name"
              data-testid="settings-ai-config-name"
              className="input-base w-[280px] max-w-full"
              value={draft.name}
              disabled={!canEdit || busyAny}
              onChange={(event) => {
                setNameTouched(true);
                patchDraft({ name: event.target.value });
              }}
              placeholder={t('settings.ai.studio.editor.namePlaceholder')}
              maxLength={80}
              spellCheck={false}
              autoComplete="off"
            />
          </SettingRow>

          {/* Endpoint */}
          <SettingRow
            label={t('settings.ai.studio.editor.endpointLabel')}
            description={isTestProvider ? t('settings.ai.studio.editor.endpointTestDesc') : t('settings.ai.studio.editor.endpointDesc')}
            htmlFor="setting-ai-config-endpoint"
          >
            <input
              id="setting-ai-config-endpoint"
              data-testid="settings-ai-config-endpoint"
              className="input-base w-[300px] max-w-full font-mono text-[11.5px]"
              value={draft.endpoint}
              disabled={!canEdit || busyAny}
              onChange={(event) => patchDraft({ endpoint: event.target.value })}
              placeholder={providerView.defaultEndpoint}
              spellCheck={false}
              autoComplete="off"
            />
          </SettingRow>

          {/* Model */}
          <SettingRow
            label={t('settings.ai.studio.editor.modelLabel')}
            description={t('settings.ai.studio.editor.modelDesc')}
            htmlFor="setting-ai-config-model"
          >
            <div className="flex flex-col items-end gap-1">
              <input
                id="setting-ai-config-model"
                data-testid="settings-ai-config-model"
                className="input-base w-[280px] max-w-full font-mono text-[11.5px]"
                value={draft.model}
                list="ai-model-suggestions"
                disabled={!canEdit || busyAny}
                onChange={(event) => patchDraft({ model: event.target.value })}
                placeholder={providerView.defaultModel}
                spellCheck={false}
                autoComplete="off"
              />
              <datalist id="ai-model-suggestions">
                {modelSuggestions(draft.provider).map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </div>
          </SettingRow>

          {/* API key */}
          <SettingRow
            label={t('settings.ai.studio.editor.apiKeyLabel')}
            description={t('settings.ai.studio.editor.apiKeyDesc')}
            htmlFor="setting-ai-config-apikey"
            badge={
              <Badge
                data-testid="settings-ai-key-status"
                data-source={selectedConfigForView?.apiKeySource ?? 'none'}
                variant={keyStatus.tone === 'warn' ? 'warn' : keyStatus.tone === 'ok' ? 'ok' : keyStatus.tone === 'info' ? 'info' : 'neutral'}
                size="xs"
                dot
              >
                {keyStatus.label}
              </Badge>
            }
          >
            <div className="flex w-full flex-col items-end gap-1.5">
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <input
                  id="setting-ai-config-apikey"
                  data-testid="settings-ai-config-apikey"
                  type="password"
                  className="input-base w-[200px] max-w-full"
                  value={keyDraft}
                  disabled={!canEdit || busyAny}
                  onChange={(event) => {
                    setKeyDraft(event.target.value);
                    setKeyError(null);
                  }}
                  placeholder={
                    selectedKeyConfigured
                      ? t('settings.ai.studio.editor.apiKeyReplacePlaceholder')
                      : t('settings.ai.studio.editor.apiKeyPlaceholder')
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-describedby="setting-ai-apikey-note"
                />
                <Button
                  data-testid="settings-ai-config-key-save"
                  size="sm"
                  variant="secondary"
                  icon={KeyRound}
                  loading={busy === 'key-save'}
                  disabled={!canEdit || busyAny || !keyDraft.trim()}
                  onClick={() => void handleSaveKey()}
                >
                  {t('settings.ai.studio.editor.saveKey')}
                </Button>
                <Button
                  data-testid="settings-ai-config-key-clear"
                  size="sm"
                  variant="ghost"
                  icon={Eraser}
                  loading={busy === 'key-clear'}
                  disabled={!canEdit || busyAny || (!keyDraft && !selectedKeyConfigured)}
                  onClick={() => void handleClearKey()}
                >
                  {t('settings.ai.studio.editor.clearKey')}
                </Button>
              </div>
              <div id="setting-ai-apikey-note" className="max-w-[52ch] text-right text-[10px] leading-snug text-faint">
                {keyStatus.detail}
                {isTestProvider ? ' ' + t('settings.ai.studio.editor.apiKeyTestHint') : ''}
                {isLocalProvider ? ' ' + t('settings.ai.studio.editor.apiKeyLocalHint') : ''}
              </div>
              {keyError ? (
                <div role="alert" data-testid="settings-ai-key-error" className="text-right text-[10.5px] text-danger">
                  {keyError}
                </div>
              ) : null}
            </div>
          </SettingRow>

          {/* Advanced generation parameters */}
          <div className="flex items-center justify-between px-4 pb-1 pt-2.5">
            <span className="eyebrow">{t('settings.ai.studio.editor.advancedTitle')}</span>
          </div>
          <SettingRow label={t('settings.ai.studio.editor.temperatureLabel')} description={t('settings.ai.studio.editor.temperatureDesc')} htmlFor="setting-ai-config-temperature">
            <input
              id="setting-ai-config-temperature"
              data-testid="settings-ai-config-temperature"
              type="number"
              min={0}
              max={2}
              step={0.05}
              className="input-base w-[110px] text-right font-mono text-[11.5px]"
              value={draft.temperature}
              disabled={!canEdit || busyAny}
              onChange={(event) => patchDraft({ temperature: event.target.value === '' ? 0 : Number(event.target.value) })}
            />
          </SettingRow>
          <SettingRow label={t('settings.ai.studio.editor.maxTokensLabel')} description={t('settings.ai.studio.editor.maxTokensDesc')} htmlFor="setting-ai-config-maxtokens">
            <input
              id="setting-ai-config-maxtokens"
              data-testid="settings-ai-config-maxtokens"
              type="number"
              min={64}
              max={32000}
              step={64}
              className="input-base w-[130px] text-right font-mono text-[11.5px]"
              value={draft.maxTokens}
              disabled={!canEdit || busyAny}
              onChange={(event) => patchDraft({ maxTokens: event.target.value === '' ? 0 : Number(event.target.value) })}
            />
          </SettingRow>
          <SettingRow label={t('settings.ai.studio.editor.contextWindowLabel')} description={t('settings.ai.studio.editor.contextWindowDesc')} htmlFor="setting-ai-config-contextwindow">
            <input
              id="setting-ai-config-contextwindow"
              data-testid="settings-ai-config-contextwindow"
              type="number"
              min={1024}
              max={1000000}
              step={1024}
              className="input-base w-[140px] text-right font-mono text-[11.5px]"
              value={draft.contextWindow}
              disabled={!canEdit || busyAny}
              onChange={(event) => patchDraft({ contextWindow: event.target.value === '' ? 0 : Number(event.target.value) })}
            />
          </SettingRow>
          <SettingRow label={t('settings.ai.studio.editor.timeoutLabel')} description={t('settings.ai.studio.editor.timeoutDesc')} htmlFor="setting-ai-config-timeout">
            <input
              id="setting-ai-config-timeout"
              data-testid="settings-ai-config-timeout"
              type="number"
              min={3000}
              max={180000}
              step={1000}
              className="input-base w-[130px] text-right font-mono text-[11.5px]"
              value={draft.timeoutMs}
              disabled={!canEdit || busyAny}
              onChange={(event) => patchDraft({ timeoutMs: event.target.value === '' ? 0 : Number(event.target.value) })}
            />
          </SettingRow>
          <SettingsSwitch
            testId="settings-ai-config-stream"
            checked={draft.stream}
            disabled={!canEdit || busyAny}
            onChange={(checked) => patchDraft({ stream: checked })}
            label={t('settings.ai.studio.editor.streamLabel')}
            description={t('settings.ai.studio.editor.streamDesc')}
          />
          <SettingsSwitch
            testId="settings-ai-config-enabled"
            checked={draft.enabled}
            disabled={!canEdit || busyAny}
            onChange={(checked) => patchDraft({ enabled: checked })}
            label={t('settings.ai.studio.editor.enabledLabel')}
            description={t('settings.ai.studio.editor.enabledDesc')}
          />

          {/* Editor actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-2/40 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                data-testid="settings-ai-config-save"
                variant="primary"
                size="sm"
                icon={Save}
                loading={busy === 'save'}
                disabled={!canEdit || busyAny}
                onClick={() => void handleSave()}
              >
                {busy === 'save' ? t('settings.ai.studio.editor.saving') : t('settings.ai.studio.editor.save')}
              </Button>
              {!draftIsNew ? (
                <Button
                  data-testid="settings-ai-config-activate"
                  variant={isActiveSelected ? 'subtle' : 'secondary'}
                  size="sm"
                  icon={Power}
                  loading={busy === 'activate'}
                  disabled={!canEdit || busyAny}
                  onClick={() => void handleActivate(draft.id)}
                >
                  {isActiveSelected ? t('settings.ai.studio.configs.inUse') : t('settings.ai.studio.configs.activate')}
                </Button>
              ) : null}
              {!draftIsNew ? (
                <Button
                  data-testid="settings-ai-config-remove"
                  variant="danger"
                  size="sm"
                  icon={Trash2}
                  loading={busy === 'remove'}
                  disabled={!canEdit || busyAny}
                  onClick={() => void handleRemove(draft.id)}
                >
                  {t('settings.ai.studio.configs.remove')}
                </Button>
              ) : null}
            </div>
            <span className="text-[10px] leading-snug text-faint">{t('settings.ai.studio.editor.footerHint')}</span>
          </div>
        </div>
      </SettingsCard>

      {/* ---------------- Privacy & security notes ---------------- */}
      <Callout
        tone="info"
        icon={ShieldCheck}
        title={t('settings.ai.studio.privacy.title')}
        testId="settings-ai-privacy-note"
      >
        <p>{t('settings.ai.studio.privacy.desc')}</p>
        <ul className="mt-1.5 space-y-1">
          <li className="flex items-start gap-1.5">
            <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span>{t('settings.ai.studio.privacy.keys')}</span>
          </li>
          <li className="flex items-start gap-1.5">
            <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span>{t('settings.ai.studio.privacy.scope')}</span>
          </li>
          <li className="flex items-start gap-1.5">
            <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span>{t('settings.ai.studio.privacy.test')}</span>
          </li>
          <li className="flex items-start gap-1.5">
            <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span>{t('settings.ai.studio.privacy.apply')}</span>
          </li>
        </ul>
      </Callout>

      <Callout
        tone="warn"
        icon={ShieldAlert}
        title={t('settings.ai.studio.honest.title')}
        testId="settings-ai-honest"
      >
        {t('settings.ai.studio.honest.desc')}
      </Callout>
    </SettingsSection>
  );
}
