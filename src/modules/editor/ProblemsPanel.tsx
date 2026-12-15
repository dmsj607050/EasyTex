import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookX,
  CheckCircle2,
  ChevronRight,
  FileWarning,
  FileX,
  FilterX,
  Info,
  Link2Off,
  ListChecks,
  LoaderCircle,
  MapPin,
  MapPinOff,
  MoveHorizontal,
  PackageX,
  Play,
  RotateCcw,
  ScrollText,
  Sparkles,
  Type,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { diagnosticsMessages } from '@/i18n/modules/diagnostics';
import { countDiagnostics } from '@shared/latexDiagnostics';
import type { DiagnosticCategory, LatexDiagnostic } from '@/types';
import { cn } from '@/lib/cn';
import './diagnostics.css';

/* ============================================================
 * EasyTex V0.2 — ProblemsPanel
 * Presentational list of structured LaTeX diagnostics. It never invents a
 * file/line: a location chip is rendered only when the parser marked the
 * diagnostic reliable AND supplied both file and line. Everything else keeps
 * its raw log text, shows an "unmapped" chip and stays unfiled. The parent
 * decides what a row click does (jump to source vs. reveal the Build Log).
 * ============================================================ */

export interface ProblemsPanelProps {
  diagnostics: LatexDiagnostic[];
  compiling?: boolean;
  onOpenDiagnostic: (diagnostic: LatexDiagnostic) => void;
  onCompile?: () => void;
  onShowLog?: () => void;
  /** V0.4: open the AI writing panel in compile-fix mode for a diagnostic. */
  onAiAssist?: (diagnostic: LatexDiagnostic, index: number) => void;
}

export type ProblemsFilter = 'all' | 'errors' | 'warnings';

/** Pure filter helper (exported for unit tests / reuse). */
export function filterDiagnostics(diagnostics: LatexDiagnostic[], filter: ProblemsFilter): LatexDiagnostic[] {
  if (filter === 'errors') return diagnostics.filter((item) => item.severity === 'error');
  if (filter === 'warnings') return diagnostics.filter((item) => item.severity === 'warning');
  return diagnostics;
}

const CATEGORY_ICONS: Record<DiagnosticCategory, LucideIcon> = {
  syntax: FileWarning,
  'undefined-reference': Link2Off,
  'undefined-citation': BookX,
  'missing-file': FileX,
  'missing-package': PackageX,
  box: MoveHorizontal,
  font: Type,
  other: Info,
};

const FILTER_TEST_IDS: Record<ProblemsFilter, string> = {
  all: 'problems-filter-all',
  errors: 'problems-filter-errors',
  warnings: 'problems-filter-warnings',
};

/** A diagnostic may only be rendered as a source location when every piece is present. */
function hasReliableLocation(diagnostic: LatexDiagnostic): boolean {
  return (
    diagnostic.reliable === true &&
    typeof diagnostic.file === 'string' &&
    diagnostic.file.length > 0 &&
    typeof diagnostic.line === 'number' &&
    Number.isFinite(diagnostic.line) &&
    diagnostic.line > 0
  );
}

export function ProblemsPanel({ diagnostics, compiling = false, onOpenDiagnostic, onCompile, onShowLog, onAiAssist }: ProblemsPanelProps) {
  const { locale, t: translate } = useI18n();
  const [filter, setFilter] = useState<ProblemsFilter>('all');
  const items = diagnostics ?? [];
  const { errors, warnings } = countDiagnostics(items);
  const visible = useMemo(() => filterDiagnostics(items, filter), [items, filter]);

  /* Localized fallback keeps the panel readable even before the lead registers
     diagnosticsMessages in src/i18n/index.ts; once registered, translate() wins. */
  const t = (key: string, vars?: Record<string, string | number>, fallback?: string): string =>
    translate(key, vars, fallback ?? diagnosticsMessages[key]?.[locale] ?? key);

  const errorText = t(errors === 1 ? 'diagnostics.error' : 'diagnostics.errors', { n: errors });
  const warningText = t(warnings === 1 ? 'diagnostics.warning' : 'diagnostics.warnings', { n: warnings });
  const hasItems = items.length > 0;
  const showEmptyState = !hasItems && !compiling;
  const state = compiling && !hasItems ? 'compiling' : !hasItems ? 'empty' : visible.length === 0 ? 'filtered-empty' : 'list';

  const filterOptions: Array<{ value: ProblemsFilter; label: string; count: number; tone?: 'errors' | 'warnings' }> = [
    { value: 'all', label: t('diagnostics.filter.all'), count: items.length },
    { value: 'errors', label: t('diagnostics.filter.errors'), count: errors, tone: 'errors' },
    { value: 'warnings', label: t('diagnostics.filter.warnings'), count: warnings, tone: 'warnings' },
  ];

  return (
    <section
      data-testid="problems-panel"
      data-state={state}
      aria-label={t('diagnostics.aria')}
      className="problems-panel"
    >
      <header className="problems-header">
        <div className="problems-heading">
          <span className="problems-title">
            <ListChecks aria-hidden="true" />
            <span className="problems-title-text">{t('diagnostics.title')}</span>
          </span>
          <span data-testid="problems-count" className="problems-count">
            <span className={errors > 0 ? 'is-error' : undefined}>{errorText}</span>
            {/* Keep spaces around the separator so textContent reads "2 errors · 3 warnings". */}
            <span className="problems-count-dot" aria-hidden="true">{' · '}</span>
            <span className={warnings > 0 ? 'is-warn' : undefined}>{warningText}</span>
          </span>
        </div>

        <div className="problems-toolbar">
          <div className="problems-filters" role="group" aria-label={t('diagnostics.filter.aria')}>
            {filterOptions.map((option) => {
              const active = filter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  data-testid={FILTER_TEST_IDS[option.value]}
                  data-filter={option.value}
                  aria-pressed={active}
                  className={cn(
                    'problems-filter',
                    active && 'is-active',
                    option.tone === 'errors' && 'is-errors',
                    option.tone === 'warnings' && 'is-warnings',
                  )}
                  onClick={() => setFilter(option.value)}
                >
                  <span>{option.label}</span>
                  <span className="problems-filter-count">{option.count}</span>
                </button>
              );
            })}
          </div>
          <div className="problems-actions">
            {onAiAssist && hasItems ? (
              <Button
                size="xs"
                variant="secondary"
                icon={Sparkles}
                disabled={compiling}
                onClick={() => {
                  const targetIndex = Math.max(0, items.findIndex((item) => item.severity === 'error'));
                  const target = items[targetIndex] ?? items[0];
                  if (target) onAiAssist(target, items.indexOf(target));
                }}
                data-testid="problems-ai-assist"
                title={t('diagnostics.aiAssistTitle', undefined, 'AI 修复：生成解释、最小修复与试编译，确认后才应用')}
              >
                {t('diagnostics.aiAssist', undefined, 'AI 修复')}
              </Button>
            ) : null}
            {onShowLog ? (
              <Button
                size="xs"
                variant="ghost"
                icon={ScrollText}
                onClick={onShowLog}
                data-testid="problems-show-log"
                title={t('diagnostics.showLog')}
              >
                {t('diagnostics.showLog')}
              </Button>
            ) : null}
            {onCompile && !showEmptyState ? (
              <Button
                size="xs"
                variant="secondary"
                icon={compiling ? undefined : Play}
                loading={compiling}
                disabled={compiling}
                onClick={onCompile}
                data-testid="problems-compile"
                title={t('diagnostics.recompile')}
              >
                {t('diagnostics.recompile')}
              </Button>
            ) : null}
          </div>
        </div>
      </header>

      {state === 'compiling' ? (
        <div className="problems-empty is-compiling" data-testid="problems-compiling" role="status" aria-live="polite">
          <span className="problems-empty-icon is-compiling">
            <LoaderCircle className="animate-spin-slow" aria-hidden="true" />
          </span>
          <span className="problems-empty-copy">
            <span className="problems-empty-title">{t('diagnostics.compiling')}</span>
            <span className="problems-empty-desc">{t('diagnostics.compilingDesc')}</span>
          </span>
        </div>
      ) : state === 'empty' ? (
        <div className="problems-empty" data-testid="problems-empty" role="status">
          <span className="problems-empty-icon is-ok">
            <CheckCircle2 aria-hidden="true" />
          </span>
          <span className="problems-empty-copy">
            <span className="problems-empty-title">{t('diagnostics.emptyTitle')}</span>
            <span className="problems-empty-desc">{t('diagnostics.emptyDesc')}</span>
          </span>
          {onCompile ? (
            <Button
              size="xs"
              variant="subtle"
              icon={Play}
              onClick={onCompile}
              data-testid="problems-compile"
              className="btn-cta"
            >
              {t('diagnostics.recompile')}
            </Button>
          ) : null}
        </div>
      ) : state === 'filtered-empty' ? (
        <div className="problems-empty" data-testid="problems-filtered-empty" role="status">
          <span className="problems-empty-icon">
            <FilterX aria-hidden="true" />
          </span>
          <span className="problems-empty-copy">
            <span className="problems-empty-title">{t('diagnostics.filteredEmptyTitle')}</span>
            <span className="problems-empty-desc">{t('diagnostics.filteredEmptyDesc')}</span>
          </span>
          <Button
            size="xs"
            variant="secondary"
            icon={RotateCcw}
            onClick={() => setFilter('all')}
            data-testid="problems-clear-filter"
            className="btn-cta"
          >
            {t('diagnostics.clearFilter')}
          </Button>
        </div>
      ) : (
        <div data-testid="problems-list" className="problems-list" role="region" aria-label={t('diagnostics.listAria')}>
          {visible.map((diagnostic) => {
            const diagnosticIndex = Math.max(0, items.indexOf(diagnostic));
            const mapped = hasReliableLocation(diagnostic);
            const CategoryIcon = CATEGORY_ICONS[diagnostic.category] ?? Info;
            const SeverityIcon = diagnostic.severity === 'error' ? XCircle : AlertTriangle;
            const categoryKey = `diagnostics.category.${diagnostic.category}`;
            const categoryLabel = diagnosticsMessages[categoryKey] ? t(categoryKey) : t('diagnostics.category.other');
            const severityLabel = t(diagnostic.severity === 'error' ? 'diagnostics.severity.error' : 'diagnostics.severity.warning');
            const file = diagnostic.file;
            const line = diagnostic.line;
            const rawText = (diagnostic.raw || diagnostic.message || '').trim();
            const rawOneLine = rawText.replace(/\s+/g, ' ');
            const messageText = (diagnostic.message || '').trim();
            const showRaw = !mapped && rawOneLine.length > 0 && rawOneLine !== messageText.replace(/\s+/g, ' ');
            const hint = mapped
              ? t('diagnostics.openMapped', { file: file ?? '', line: line ?? '' })
              : t('diagnostics.unmappedTitle');
            const rowTitle = [rawText || messageText, hint].filter(Boolean).join('\n');
            const ariaLabel = mapped
              ? t('diagnostics.rowAriaMapped', { severity: severityLabel, category: categoryLabel, message: messageText, file: file ?? '', line: line ?? '' })
              : t('diagnostics.rowAriaUnmapped', { severity: severityLabel, category: categoryLabel, message: messageText });
            return (
              <div key={diagnostic.id} className="problem-item" data-testid={'problem-item-' + diagnostic.id}>
              <button
                key={diagnostic.id}
                type="button"
                data-testid={'problem-row-' + diagnostic.id}
                data-severity={diagnostic.severity}
                data-category={diagnostic.category}
                data-reliable={mapped ? 'true' : 'false'}
                className={cn('problem-row', diagnostic.severity === 'error' ? 'is-error' : 'is-warn')}
                onClick={() => onOpenDiagnostic(diagnostic)}
                aria-label={ariaLabel}
                title={rowTitle}
              >
                <span className="problem-sev" aria-hidden="true">
                  <SeverityIcon />
                </span>
                <span className="problem-body">
                  <span className="problem-msg">{diagnostic.message}</span>
                  <span className="problem-meta">
                    <Badge variant="neutral" size="xs" className="problem-cat-badge" data-testid="problem-category">
                      <CategoryIcon aria-hidden="true" />
                      <span>{categoryLabel}</span>
                    </Badge>
                    {mapped ? (
                      <Badge
                        variant="accent"
                        size="xs"
                        className="problem-location"
                        data-testid="problem-location"
                        title={t('diagnostics.openMapped', { file: file ?? '', line: line ?? '' })}
                      >
                        <MapPin aria-hidden="true" />
                        <span className="problem-location-text">
                          {file}:{line}
                        </span>
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        size="xs"
                        className="problem-unreliable"
                        data-testid="problem-unreliable"
                        title={t('diagnostics.unmappedTitle')}
                      >
                        <MapPinOff aria-hidden="true" />
                        <span>{t('diagnostics.unmapped')}</span>
                      </Badge>
                    )}
                    {showRaw ? (
                      <span className="problem-raw" title={rawText}>
                        <span className="problem-raw-label">{t('diagnostics.rawLabel')}</span>
                        <span className="problem-raw-text">{rawOneLine}</span>
                      </span>
                    ) : null}
                  </span>
                </span>
                <ChevronRight className="problem-chevron" aria-hidden="true" />
              </button>
              {onAiAssist ? (
                <button
                  type="button"
                  className="problem-ai-fix"
                  data-testid={'problem-ai-fix-' + diagnosticIndex}
                  data-diagnostic-id={diagnostic.id}
                  title={t('diagnostics.aiAssistRowTitle', undefined, '让 AI 解释并修复这条诊断（先试编译，确认后才应用）')}
                  aria-label={t('diagnostics.aiAssistRowAria', { message: diagnostic.message }, 'AI 修复此诊断')}
                  disabled={compiling}
                  onClick={(event) => {
                    event.stopPropagation();
                    onAiAssist(diagnostic, diagnosticIndex);
                  }}
                >
                  <Sparkles aria-hidden="true" />
                  <span>AI</span>
                </button>
              ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
