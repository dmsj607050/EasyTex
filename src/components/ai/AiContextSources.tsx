import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, FileStack, ShieldCheck } from 'lucide-react';
import type { ContextSourceKind, ResearchContextSource } from '@shared/aiContracts';
import type { AiUiContextMeta } from '@/store/useAiStore';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';

function testIdPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'source';
}

const SOURCE_KIND_KEYS: Record<ContextSourceKind, string> = {
  project: 'ai.contextSources.kind.project',
  file: 'ai.contextSources.kind.file',
  section: 'ai.contextSources.kind.section',
  paragraph: 'ai.contextSources.kind.paragraph',
  selection: 'ai.contextSources.kind.selection',
  float: 'ai.contextSources.kind.float',
  table: 'ai.contextSources.kind.table',
  figure: 'ai.contextSources.kind.figure',
  literature: 'ai.contextSources.kind.literature',
  term: 'ai.contextSources.kind.term',
  reference: 'ai.contextSources.kind.reference',
  experiment: 'ai.contextSources.kind.experiment',
  task: 'ai.contextSources.kind.task',
  diagnostic: 'ai.contextSources.kind.diagnostic',
  'compile-log': 'ai.contextSources.kind.compileLog',
};

export interface AiContextSourcesProps {
  sources: ResearchContextSource[];
  meta?: AiUiContextMeta;
}

/**
 * Context-source transparency panel: every considered source with included /
 * skipped state, reason, char count and the prompt budget, plus the server's
 * privacy note for the selected scope.
 */
export function AiContextSources({ sources, meta }: AiContextSourcesProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const list = sources ?? [];
  const included = list.filter((source) => source.included);
  const skipped = list.filter((source) => !source.included);
  const budget = meta?.budget;
  const testIds = useMemo(() => {
    const counts = new Map<string, number>();
    return list.map((source) => {
      const base = testIdPart(source.id);
      const count = (counts.get(base) ?? 0) + 1;
      counts.set(base, count);
      return 'ai-context-source-' + base + (count > 1 ? '-' + count : '');
    });
  }, [list]);

  return (
    <div data-testid="ai-context-sources" className="mt-2 overflow-hidden rounded-lg border border-line bg-surface/50">
      <button
        type="button"
        data-testid="ai-context-sources-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
      >
        <span className="eyebrow flex items-center gap-1.5">
          <FileStack className="h-3 w-3 text-accent" aria-hidden="true" />
          {t('ai.contextSources.title')}
        </span>
        <span className="flex flex-wrap items-center gap-1">
          {budget ? (
            <span className="mono text-[9.5px] text-faint" title={t('ai.contextSources.budgetHint')}>
              {t('ai.contextSources.budget', { used: budget.usedChars, max: budget.maxChars })}
            </span>
          ) : null}
          <Badge variant={included.length ? 'ok' : 'neutral'} size="xs">
            {t('ai.contextSources.includedCount', { count: included.length })}
          </Badge>
          {skipped.length ? (
            <Badge variant="warn" size="xs">
              {t('ai.contextSources.skippedCount', { count: skipped.length })}
            </Badge>
          ) : null}
          <ChevronDown className={cn('h-3 w-3 text-faint transition-transform', open && 'rotate-180')} aria-hidden="true" />
        </span>
      </button>

      {open ? (
        <div className="border-t border-line/70 px-2.5 py-2">
          {meta?.scopeLabel ? (
            <div className="mb-1.5 text-[10px] leading-snug text-muted">
              <span className="font-semibold text-ink-2">{t('ai.contextSources.scope')}</span> {meta.scopeLabel}
            </div>
          ) : null}
          {list.length === 0 ? (
            <div className="text-[10.5px] text-faint">{t('ai.contextSources.empty')}</div>
          ) : (
            <ul className="space-y-1">
              {list.map((source, index) => (
                <li
                  key={source.id + '-' + index}
                  data-testid={testIds[index]}
                  data-included={source.included ? 'true' : 'false'}
                  data-kind={source.kind}
                  className={cn(
                    'rounded-md border px-2 py-1',
                    source.included ? 'border-line bg-panel/70' : 'border-dashed border-line bg-surface/30 opacity-80',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant={source.included ? 'accent' : 'neutral'} size="xs">
                          {t(SOURCE_KIND_KEYS[source.kind] ?? 'ai.contextSources.kind.file')}
                        </Badge>
                        <span className={cn('min-w-0 break-words text-[11px] font-medium', source.included ? 'text-ink-2' : 'text-muted')}>
                          {source.label}
                        </span>
                        {source.included ? (
                          <Badge variant="ok" size="xs">{t('ai.contextSources.included')}</Badge>
                        ) : (
                          <Badge variant="warn" size="xs">{t('ai.contextSources.skipped')}</Badge>
                        )}
                      </div>
                      {source.detail || source.reason ? (
                        <div className="mt-0.5 break-words text-[10px] leading-snug text-faint">
                          {source.detail ? <span>{source.detail}</span> : null}
                          {source.detail && source.reason ? <span> · </span> : null}
                          {source.reason ? <span>{source.reason}</span> : null}
                        </div>
                      ) : null}
                      {source.file && !source.detail ? (
                        <div className="mono mt-0.5 truncate text-[9.5px] text-faint">{source.file}{source.page ? ' · p.' + source.page : ''}</div>
                      ) : null}
                    </div>
                    <span className="mono shrink-0 text-[9.5px] text-faint">{t('ai.contextSources.chars', { count: source.chars })}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {budget?.truncated ? (
            <div data-testid="ai-context-truncated" className="mt-1.5 flex items-start gap-1.5 rounded-md border border-warn/25 bg-warn-soft/60 px-2 py-1.5 text-[10px] leading-snug text-ink-2">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-warn" aria-hidden="true" />
              {t('ai.contextSources.truncated')}
            </div>
          ) : null}

          {meta?.privacyNote ? (
            <div
              data-testid="ai-context-privacy"
              className="mt-1.5 flex items-start gap-1.5 rounded-md border border-info/25 bg-info-soft/50 px-2 py-1.5 text-[10px] leading-snug text-ink-2"
            >
              <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-info" aria-hidden="true" />
              <span>{meta.privacyNote}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
