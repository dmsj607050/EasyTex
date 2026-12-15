import { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eraser,
  Info,
  LoaderCircle,
  Play,
  RotateCcw,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import { Badge, Button, IconButton } from '@/components/ui';
import { useEditorStore, type CompileState } from '@/store/useEditorStore';
import { useRuntimeStore } from '@/store/useRuntimeStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import type { CompileLogLine, LatexDiagnostic } from '@/types';
import { ProblemsPanel } from './ProblemsPanel';

interface CompileLogPanelProps {
  onCompile: () => void;
  onForceCompile: () => void;
  onCancel: () => void;
  onClose: () => void;
  onClear: () => void;
  onRunDemo: () => void;
  onOpenDiagnostic: (diagnostic: LatexDiagnostic) => void;
  onSwitchTab: (tab: 'log' | 'problems') => void;
  /** V0.4: compile-fix assistant for a diagnostic. */
  onAiAssist?: (diagnostic: LatexDiagnostic, index: number) => void;
}

function LevelIcon({ level }: { level: CompileLogLine['level'] }) {
  if (level === 'warn') return <AlertTriangle className="h-3 w-3" aria-hidden="true" />;
  if (level === 'error') return <XCircle className="h-3 w-3" aria-hidden="true" />;
  if (level === 'success') return <CheckCircle2 className="h-3 w-3" aria-hidden="true" />;
  return <Info className="h-3 w-3" aria-hidden="true" />;
}

function statusMeta(status: CompileState['status']): {
  key: string;
  fallback: string;
  variant: 'neutral' | 'info' | 'ok' | 'warn' | 'danger';
} {
  switch (status) {
    case 'compiling':
      return { key: 'latex.panel.statusCompiling', fallback: 'Compiling…', variant: 'info' };
    case 'success':
      return { key: 'latex.panel.statusSuccess', fallback: 'Build passed', variant: 'ok' };
    case 'warning':
      return { key: 'latex.panel.statusWarning', fallback: 'Passed with warnings', variant: 'warn' };
    case 'error':
      return { key: 'latex.panel.statusError', fallback: 'Build failed', variant: 'danger' };
    case 'cancelled':
      return { key: 'latex.panel.statusCancelled', fallback: 'Cancelled', variant: 'neutral' };
    case 'timeout':
      return { key: 'latex.panel.statusTimeout', fallback: 'Timed out', variant: 'danger' };
    default:
      return { key: 'latex.panel.statusIdle', fallback: 'Idle', variant: 'neutral' };
  }
}

/**
 * Bottom build dock with two tabs:
 *  - Problems: structured diagnostics from the real compiler (clickable when a
 *    reliable source location exists; raw log retained for everything else).
 *  - Build Log: streamed raw output from the local latexmk/TeX processes, or
 *    clearly labelled demo output when the demo compiler was used.
 */
export function CompileLogPanel({
  onCompile,
  onForceCompile,
  onCancel,
  onClose,
  onClear,
  onRunDemo,
  onOpenDiagnostic,
  onSwitchTab,
  onAiAssist,
}: CompileLogPanelProps) {
  const { t, locale } = useI18n();
  const compile = useEditorStore((state) => state.compile);
  const serviceStatus = useRuntimeStore((state) => state.serviceStatus);
  const contentRef = useRef<HTMLDivElement>(null);
  const {
    status,
    logs,
    diagnostics,
    errors,
    warnings,
    pages,
    durationMs,
    lastCompiledAt,
    cached,
    pdfJobId,
    stale,
    compileSource,
    dockTab,
    mainFile,
    message,
  } = compile;
  const compiling = status === 'compiling';
  const meta = statusMeta(status);
  const isDemo = compileSource === 'demo';
  const isReal = compileSource === 'local';
  const panelTab = dockTab === 'problems' ? 'problems' : 'log';
  const problemCount = diagnostics.length;
  const hasError = status === 'error' || status === 'timeout';

  /* Autoscroll to the newest line while logs stream in. */
  useEffect(() => {
    if (panelTab !== 'log') return;
    const element = contentRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [logs.length, status, panelTab]);

  const lastClock = lastCompiledAt
    ? new Date(lastCompiledAt).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour12: false })
    : null;

  const handleCopy = async () => {
    try {
      const text = logs.map((line) => '[' + line.time + '] ' + line.text).join('\n');
      await navigator.clipboard.writeText(text);
    } catch {
      /* clipboard may be unavailable; no-op */
    }
  };

  return (
    <section
      data-testid="compile-log-panel"
      aria-label={t('latex.panel.aria', undefined, 'Build panel')}
      className="ed-compile-panel flex shrink-0 flex-col border-t border-line bg-panel"
    >
      <header className="compile-header">
        <div className="compile-header-left">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="compile-title">{t('latex.panel.title', undefined, 'Build')}</span>
          {isDemo ? (
            <Badge variant="warn" size="xs" data-testid="compile-demo-badge">{t('latex.panel.demoBadge', undefined, 'Demo build · simulated')}</Badge>
          ) : isReal ? (
            <Badge variant="ok" size="xs" dot data-testid="compile-real-badge">{t('latex.panel.realBadge', undefined, 'Real LaTeX')}</Badge>
          ) : null}
          <Badge variant={meta.variant} size="xs" dot className={compiling ? 'animate-pulse-soft' : undefined} data-testid="compile-status-badge">
            {t(meta.key, undefined, meta.fallback)}
          </Badge>
          {cached ? <Badge variant="outline" size="xs" data-testid="compile-cached-badge">{t('latex.panel.cached', undefined, 'Cache hit')}</Badge> : null}
          <span className="compile-counts">
            <span className={cn('compile-count', errors > 0 && 'is-error')} data-testid="compile-error-count">
              {t('latex.panel.errors', { n: errors }, errors + ' errors')}
            </span>
            <span className={cn('compile-count', warnings > 0 && 'is-warn')} data-testid="compile-warning-count">
              {t('latex.panel.warnings', { n: warnings }, warnings + ' warnings')}
            </span>
            {lastCompiledAt ? (
              <>
                {pages > 0 ? <span className="compile-count">{t('latex.panel.pages', { n: pages }, pages + ' p.')}</span> : null}
                {durationMs !== null ? (
                  <span className="compile-count">
                    {durationMs === 0 ? '<0.1 s' : t('latex.panel.duration', { seconds: (durationMs / 1000).toFixed(1) }, (durationMs / 1000).toFixed(1) + 's')}
                  </span>
                ) : null}
                {lastClock ? (
                  <span className="compile-count compile-count-time" title={t('latex.panel.lastBuildAt', { time: lastClock }, 'Built ' + lastClock)}>
                    {t('latex.panel.lastBuildAt', { time: lastClock }, 'Built ' + lastClock)}
                  </span>
                ) : null}
              </>
            ) : null}
          </span>
        </div>
        <div className="compile-header-right">
          {compiling ? (
            <Button
              size="xs"
              variant="danger"
              icon={Square}
              onClick={onCancel}
              data-testid="compile-cancel"
            >
              {t('latex.panel.cancel', undefined, 'Cancel build')}
            </Button>
          ) : (
            <>
              <Button
                size="xs"
                variant="secondary"
                icon={Play}
                onClick={onCompile}
                data-testid="compile-rebuild"
              >
                {t('latex.panel.rebuild', undefined, 'Rebuild')}
              </Button>
              {isReal ? (
                <Button
                  size="xs"
                  variant="ghost"
                  icon={RotateCcw}
                  onClick={onForceCompile}
                  title={t('latex.panel.forced', undefined, 'Force rebuild (ignore cache)')}
                  data-testid="compile-force"
                >
                  <span className="hidden md:inline">{t('latex.panel.forceRebuild', undefined, 'Force rebuild')}</span>
                </Button>
              ) : null}
            </>
          )}
          <Button
            size="xs"
            variant="ghost"
            icon={Copy}
            disabled={logs.length === 0}
            onClick={() => void handleCopy()}
            data-testid="compile-copy-log"
          >
            <span className="hidden lg:inline">{t('latex.panel.copyLog', undefined, 'Copy log')}</span>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            icon={Eraser}
            disabled={logs.length === 0 && diagnostics.length === 0}
            onClick={onClear}
            data-testid="compile-clear"
          >
            {t('latex.panel.clear', undefined, 'Clear')}
          </Button>
          <IconButton
            label={t('latex.panel.close', undefined, 'Collapse build panel')}
            icon={ChevronDown}
            size="sm"
            onClick={onClose}
            data-testid="compile-close"
          />
        </div>
      </header>

      <div className="flex shrink-0 items-center gap-1 border-b border-line bg-panel-2/70 px-2" role="tablist" aria-label={t('latex.panel.aria', undefined, 'Build panel')}>
        <button
          type="button"
          role="tab"
          aria-selected={panelTab === 'problems'}
          data-testid="compile-tab-problems"
          onClick={() => onSwitchTab('problems')}
          className={cn(
            'inline-flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            panelTab === 'problems' ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink',
          )}
        >
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          {t('latex.panel.tabProblems', undefined, 'Problems')}
          <span
            className={cn(
              'rounded-sm px-1 font-mono text-[9.5px] tabular-nums',
              errors > 0 ? 'bg-danger-soft text-danger' : problemCount > 0 ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-faint',
            )}
            data-testid="compile-problem-count"
          >
            {problemCount}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={panelTab === 'log'}
          data-testid="compile-tab-log"
          onClick={() => onSwitchTab('log')}
          className={cn(
            'inline-flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            panelTab === 'log' ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink',
          )}
        >
          <Terminal className="h-3 w-3" aria-hidden="true" />
          {t('latex.panel.tabLog', undefined, 'Build Log')}
          {logs.length > 0 ? <span className="rounded-sm bg-surface-2 px-1 font-mono text-[9.5px] tabular-nums text-faint">{logs.length}</span> : null}
        </button>
        <span className="ml-auto hidden min-w-0 items-center gap-2 px-2 text-[10px] text-faint md:flex">
          {mainFile ? <span className="mono truncate">{mainFile}</span> : null}
          {serviceStatus === 'unavailable' ? <Badge variant="danger" size="xs">{t('latex.panel.serviceUnavailable', undefined, 'Local service offline')}</Badge> : null}
        </span>
      </div>

      {isDemo ? (
        <div className="flex items-center gap-1.5 border-b border-warn/20 bg-warn-soft/60 px-3 py-1.5 text-[10.5px] leading-relaxed text-warn" data-testid="compile-demo-note" role="note">
          <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
          {t('latex.panel.demoNote', undefined, 'This is a demo compile (simulated logs + demo preview), not a real LaTeX result.')}
        </div>
      ) : null}

      {hasError && pdfJobId ? (
        <div className="flex items-start gap-1.5 border-b border-warn/20 bg-warn-soft/60 px-3 py-1.5 text-[10.5px] leading-relaxed text-warn" data-testid="compile-stale-note" role="status">
          <AlertTriangle className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            {t('latex.panel.staleNote', undefined, 'Build failed: the previous successful PDF is still shown and does not reflect the current sources.')}
          </span>
        </div>
      ) : null}

      {panelTab === 'problems' ? (
        <ProblemsPanel
          diagnostics={diagnostics}
          compiling={compiling}
          onOpenDiagnostic={onOpenDiagnostic}
          onAiAssist={onAiAssist}
          onCompile={onCompile}
          onShowLog={() => onSwitchTab('log')}
        />
      ) : (
        <div
          ref={contentRef}
          data-testid="compile-log-content"
          role="log"
          aria-live="polite"
          aria-label={t('latex.panel.logAria', undefined, 'Build log output')}
          className="compile-log min-h-0 flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[11px] leading-[1.65]"
        >
          {logs.length === 0 ? (
            <div className="compile-empty">
              {compiling ? (
                <div className="compile-empty-inner">
                  <LoaderCircle className="h-4 w-4 animate-spin-slow text-accent" aria-hidden="true" />
                  <span>{t('latex.panel.starting', undefined, 'Starting local LaTeX build…')}</span>
                </div>
              ) : (
                <div className="compile-empty-inner">
                  <Terminal className="h-4 w-4 text-muted" aria-hidden="true" />
                  <div className="max-w-[440px] text-center">
                    <div className="text-[12px] font-medium text-ink-2">{t('latex.panel.emptyTitle', undefined, 'No build yet')}</div>
                    <div className="mt-0.5 text-[11px] leading-relaxed text-muted">
                      {serviceStatus === 'unavailable'
                        ? t('latex.panel.emptyDemoDesc', undefined, 'The local LaTeX service is unavailable.')
                        : t('latex.panel.emptyDesc', undefined, 'Click Compile to run the real local LaTeX engine.')}
                    </div>
                    {message ? <div className="mt-1 text-[10.5px] text-danger">{message}</div> : null}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <Button size="xs" variant="subtle" icon={Play} onClick={onCompile} data-testid="compile-empty-run">
                      {t('latex.panel.rebuild', undefined, 'Rebuild')}
                    </Button>
                    <Button size="xs" variant="ghost" icon={Play} onClick={onRunDemo} data-testid="compile-run-demo">
                      {t('latex.panel.runDemo', undefined, 'Run demo compile')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            logs.map((line, index) => (
              <div key={index} data-testid="compile-log-row" className={cn('compile-log-row', 'is-' + line.level)}>
                <span className="compile-log-time">{line.time}</span>
                <span className="compile-log-icon">
                  <LevelIcon level={line.level} />
                </span>
                <span className="compile-log-text">{line.text}</span>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
