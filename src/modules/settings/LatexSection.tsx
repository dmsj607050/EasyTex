import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HardDriveDownload,
  Info,
  RefreshCw,
  ScanSearch,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useI18n } from '@/i18n';
import { Badge, Button } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useRuntimeStore } from '@/store/useRuntimeStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { applyEnvironmentToSettings, ensureProjectFilesReady } from '@/lib/projectFiles';
import { cleanProjectCompileCache } from '@/lib/compileController';
import { OptionPills, SettingRow, SettingsCard, SettingsSection, SettingsSwitch } from './SettingsParts';
import { LATEX_BIB_TOOLS, LATEX_ENGINES, texBibLabel, texEngineLabel } from './settingsUtils';
import type { LatexEngine, LatexToolName } from '@/types';

const TOOL_ORDER: LatexToolName[] = ['latexmk', 'pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'synctex', 'kpsewhich'];

export function LatexSection() {
  const { t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const activeProject = useProjectStore((state) => state.projects.find((project) => project.id === activeProjectId));
  const environment = useRuntimeStore((state) => state.environment);
  const serviceStatus = useRuntimeStore((state) => state.serviceStatus);
  const serviceError = useRuntimeStore((state) => state.serviceError);
  const detecting = useRuntimeStore((state) => state.detecting);
  const refreshEnvironment = useRuntimeStore((state) => state.refreshEnvironment);
  const initialize = useRuntimeStore((state) => state.initialize);
  const [cleaning, setCleaning] = useState(false);
  const latex = settings.latex;

  useEffect(() => {
    if (environment) applyEnvironmentToSettings(environment);
  }, [environment]);

  const handleDetect = async () => {
    if (detecting) return;
    let env = await refreshEnvironment(true);
    if (!env) {
      // Retry the whole local service handshake (e.g. service was restarted).
      await initialize(true);
      env = useRuntimeStore.getState().environment;
    }
    if (env) {
      applyEnvironmentToSettings(env);
      if (env.canCompile) {
        toastSuccess(
          t('settings.latex.detectedToast'),
          t('settings.latex.detectedToastDesc', {
            dist: env.distribution ?? 'TeX',
            engines: env.engines.map((engine) => texEngineLabel(engine, t)).join(' / '),
          }),
        );
      } else {
        toastError(t('settings.latex.missingToast'), t('settings.latex.missingToastDesc'));
      }
    } else {
      toastError(t('settings.latex.detectFailed'), t('settings.latex.detectFailedDesc'));
    }
  };

  const handleCleanCache = async () => {
    if (cleaning) return;
    setCleaning(true);
    try {
      await ensureProjectFilesReady();
      const res = await cleanProjectCompileCache(activeProjectId);
      toastSuccess(t('latex.toast.cleanCacheTitle'), t('latex.toast.cleanCacheDesc', { n: res.removed }));
    } catch (error) {
      toastError(t('latex.toast.cleanCacheFailed'), error instanceof Error ? error.message : String(error));
    } finally {
      setCleaning(false);
    }
  };

  const engineName = texEngineLabel(latex.engine, t);
  const bibName = texBibLabel(latex.bibliography, t);
  const env = environment;
  const online = serviceStatus === 'available' && Boolean(env);
  const statusLabel = !online
    ? t('settings.latex.serviceOffline')
    : env?.canCompile
      ? t('settings.latex.statusDetected')
      : t('settings.latex.statusMissing');
  const statusVariant = online && env?.canCompile ? 'ok' : online ? 'danger' : 'warn';
  const versionText = env?.distribution
    ? env.distribution + (env.tools.pdflatex.version ? ' · pdfTeX ' + env.tools.pdflatex.version : '')
    : latex.texliveVersion || t('settings.latex.versionDefault');

  return (
    <SettingsSection id="latex" icon={Terminal} title={t('settings.nav.latex')} description={t('settings.latex.desc')}>
      <SettingsCard>
        <SettingRow
          label={t('settings.latex.engineLabel')}
          description={t('settings.latex.engineDesc')}
          htmlFor="setting-latex-engine"
          badge={env && !env.tools[latex.engine]?.available ? <Badge variant="danger" size="xs">{t('settings.latex.engineUnavailable')}</Badge> : undefined}
        >
          <select
            id="setting-latex-engine"
            data-testid="settings-latex-engine"
            className="select-base w-[146px]"
            value={latex.engine}
            onChange={(event) => updateSettings({ latex: { engine: event.target.value as LatexEngine } })}
          >
            {LATEX_ENGINES.map((engine) => (
              <option key={engine} value={engine}>
                {texEngineLabel(engine, t)}
                {env && !env.tools[engine]?.available ? ' — ' + t('settings.latex.engineUnavailable') : ''}
              </option>
            ))}
          </select>
        </SettingRow>

        <SettingRow label={t('settings.latex.bibLabel')} description={t('settings.latex.bibDesc')}>
          <OptionPills
            ariaLabel={t('settings.latex.bibLabel')}
            testId="settings-latex-bibliography"
            value={latex.bibliography}
            onChange={(value) => updateSettings({ latex: { bibliography: value } })}
            options={LATEX_BIB_TOOLS.map((tool) => ({
              value: tool,
              label: texBibLabel(tool, t),
              testId: 'settings-latex-bibliography-' + tool,
            }))}
          />
        </SettingRow>

        <SettingsSwitch
          testId="settings-latex-synctex"
          checked={latex.synctex}
          onChange={(checked) => updateSettings({ latex: { synctex: checked } })}
          label={t('settings.latex.synctex')}
          description={t('settings.latex.synctexDesc')}
        />

        <SettingsSwitch
          testId="settings-latex-shell-escape"
          checked={false}
          onChange={() => undefined}
          disabled
          label={t('settings.latex.shellEscape')}
          description={t('settings.latex.shellEscapeDesc')}
        />

        <SettingsSwitch
          testId="settings-latex-auto-compile"
          checked={latex.autoCompile}
          onChange={(checked) => updateSettings({ latex: { autoCompile: checked } })}
          label={t('settings.latex.autoCompile')}
          description={t('settings.latex.autoCompileDesc')}
        />

        <SettingRow
          label={t('settings.latex.autoCompileDelay')}
          description={t('settings.latex.autoCompileDesc')}
          htmlFor="setting-latex-auto-delay"
        >
          <input
            id="setting-latex-auto-delay"
            data-testid="settings-latex-auto-delay"
            type="number"
            min={300}
            max={10000}
            step={100}
            className="input-base mono w-[120px]"
            value={latex.autoCompileDelay}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value)) updateSettings({ latex: { autoCompileDelay: Math.max(300, Math.min(10000, Math.round(value))) } });
            }}
          />
          <span className="text-[10.5px] text-faint">ms</span>
        </SettingRow>

        <SettingRow
          label={t('settings.latex.timeout')}
          description={t('settings.latex.timeoutDesc')}
          htmlFor="setting-latex-timeout"
        >
          <input
            id="setting-latex-timeout"
            data-testid="settings-latex-timeout"
            type="number"
            min={5}
            max={180}
            step={5}
            className="input-base mono w-[96px]"
            value={latex.timeoutSec}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value)) updateSettings({ latex: { timeoutSec: Math.max(5, Math.min(180, Math.round(value))) } });
            }}
          />
          <span className="text-[10.5px] text-faint">s</span>
        </SettingRow>

      </SettingsCard>

      <p className="px-1 text-[10.5px] leading-relaxed text-faint">{t('settings.latex.engineHint')}</p>

      {/* Real local TeX environment card */}
      <div data-testid="settings-latex-status" className="panel-card p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 basis-[280px] items-start gap-2.5">
            <span
              className={
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ' +
                (online && env?.canCompile
                  ? 'border-ok/25 bg-ok-soft text-ok'
                  : online
                    ? 'border-danger/25 bg-danger-soft text-danger'
                    : 'border-warn/25 bg-warn-soft text-warn')
              }
            >
              {online ? <Server className="h-4 w-4" aria-hidden="true" /> : <AlertTriangle className="h-4 w-4" aria-hidden="true" />}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-[12.5px] font-semibold leading-snug text-ink">
                  {online ? t('settings.latex.realTitle') : t('settings.latex.serviceOffline')}
                </h3>
                <Badge variant={statusVariant} size="xs" dot>
                  {statusLabel}
                </Badge>
                {online ? (
                  <Badge variant="ok" size="xs" dot>
                    {t('settings.latex.serviceOnline')} · 127.0.0.1:{env?.service.port ?? 4317}
                  </Badge>
                ) : null}
                {env ? (
                  <Badge variant="outline" size="xs">
                    {env.os.platform} · {env.os.arch}
                  </Badge>
                ) : null}
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                {online
                  ? env?.canCompile
                    ? t('settings.latex.realDesc')
                    : t('settings.latex.envMissingHelp')
                  : serviceError || t('settings.latex.detectFailedDesc')}
              </p>
            </div>
          </div>
          <Button
            data-testid="settings-latex-detect"
            size="sm"
            variant="secondary"
            icon={ScanSearch}
            loading={detecting}
            disabled={detecting}
            onClick={() => void handleDetect()}
          >
            {detecting ? t('settings.latex.detecting') : t('settings.latex.detect')}
          </Button>
        </div>

        <dl className="mt-3 grid grid-cols-1 gap-x-5 gap-y-2.5 border-t border-line pt-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="eyebrow">{t('settings.latex.versionLabel')}</dt>
            <dd data-testid="settings-latex-version" className="mono mt-1.5 break-words text-[11px] leading-snug text-ink-2">
              {versionText}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="eyebrow">{t('settings.latex.osLabel')}</dt>
            <dd className="mt-1.5 break-words text-[11px] leading-snug text-ink-2">{env ? env.os.label : '—'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="eyebrow">{t('settings.latex.enginesLabel')}</dt>
            <dd className="mt-1.5 flex flex-wrap gap-1.5">
              {(['pdflatex', 'xelatex', 'lualatex'] as LatexEngine[]).map((engine) => {
                const available = Boolean(env?.tools[engine]?.available);
                return (
                  <Badge key={engine} variant={available ? 'ok' : 'neutral'} size="xs" dot>
                    {texEngineLabel(engine, t)}
                  </Badge>
                );
              })}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="eyebrow">{t('settings.latex.bibToolsLabel')}</dt>
            <dd className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge variant={env?.bibliography.bibtex ? 'ok' : 'neutral'} size="xs" dot>BibTeX</Badge>
              <Badge variant={env?.bibliography.biber ? 'ok' : 'neutral'} size="xs" dot>Biber</Badge>
              <Badge variant={env?.canSynctex ? 'ok' : 'neutral'} size="xs" dot>SyncTeX {env?.canSynctex ? 'on' : 'off'}</Badge>
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="eyebrow">{t('settings.latex.toolsLabel')}</dt>
            <dd className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {TOOL_ORDER.map((name) => {
                const tool = env?.tools[name];
                const available = Boolean(tool?.available);
                return (
                  <div
                    key={name}
                    className="flex min-w-0 items-center gap-1.5 rounded-sm border border-line bg-surface/60 px-2 py-1 text-[10.5px]"
                    title={tool?.path ?? 'not found on PATH'}
                    data-testid={'settings-latex-tool-' + name}
                  >
                    {available ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-ok" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
                    )}
                    <span className="mono truncate text-ink-2">{name}</span>
                    {tool?.version ? <span className="ml-auto shrink-0 font-mono text-[9px] text-faint">{tool.version}</span> : null}
                  </div>
                );
              })}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="eyebrow">{t('settings.latex.shellPolicyLabel')}</dt>
            <dd className="mt-1.5">
              <Badge variant="ok" size="xs" dot>{t('settings.latex.shellDisabled')}</Badge>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="eyebrow">{t('settings.latex.trustModelLabel')}</dt>
            <dd className="mt-1.5 text-[11px] leading-snug text-ink-2">{t('settings.latex.trustModelValue')}</dd>
          </div>
        </dl>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-line pt-2.5 text-[10px] text-faint">
          <span className="mono">
            {t('settings.latex.configSummary', { engine: engineName, bib: bibName, dir: '.eastex/builds' })}
          </span>
          <span className="inline-flex items-start gap-1.5">
            <ShieldCheck className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
            {t('settings.latex.sandboxNotice')}
          </span>
        </div>
      </div>

      <div className="panel-card flex flex-wrap items-start justify-between gap-3 p-3.5" data-testid="settings-latex-cache">
        <div className="flex min-w-0 flex-1 basis-[280px] items-start gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-accent">
            <HardDriveDownload className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[12.5px] font-semibold leading-snug text-ink">{t('settings.latex.cacheLabel')}</h3>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{t('settings.latex.cacheDesc')}</p>
            <p className="mt-1.5 inline-flex items-start gap-1.5 text-[10.5px] text-faint">
              <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
              {t('settings.latex.cacheNote', { project: activeProject?.name ?? activeProjectId })}
            </p>
          </div>
        </div>
        <Button
          data-testid="settings-latex-clean-cache"
          size="sm"
          variant="secondary"
          icon={cleaning ? RefreshCw : Trash2}
          loading={cleaning}
          disabled={cleaning || !online}
          onClick={() => void handleCleanCache()}
        >
          {cleaning ? t('settings.latex.cleanCacheRunning') : t('settings.latex.cleanCache')}
        </Button>
      </div>
    </SettingsSection>
  );
}
