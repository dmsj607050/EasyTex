import type { RefObject } from 'react';
import { useId } from 'react';
import { Code2, Info } from 'lucide-react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui';
import { CODE_FOCUS_CLASS, PANEL_CLASS } from './uiClasses';

export interface CodePanelProps {
  latex: string;
  flash: boolean;
  codeRef: RefObject<HTMLPreElement | null>;
  sectionRef: RefObject<HTMLElement | null>;
}

/**
 * Read-only, live-generated LaTeX source panel. Includes line numbers, a horizontal
 * scroll area (with sticky gutter), line/char counts and a target hint naming main.tex.
 * Copying is handled by the single toolbar action (no duplicate copy button here). The <pre data-testid="st-code"> contains exactly the LaTeX string.
 */
export function CodePanel({ latex, flash, codeRef, sectionRef }: CodePanelProps) {
  const { t } = useI18n();
  const headingId = useId();
  const lines = latex.split('\n');
  const lineCount = lines.length;
  const charCount = latex.length;

  return (
    <section
      ref={sectionRef}
      data-testid="st-code-panel"
      aria-labelledby={headingId}
      className={cn(
        PANEL_CLASS,
        'min-w-0 scroll-mt-4 overflow-hidden transition-shadow duration-200',
        flash && 'ring-2 ring-accent/60 ring-offset-1 ring-offset-canvas',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-line px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Code2 className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <h2 id={headingId} className="text-[12.5px] font-semibold tracking-[-0.01em] text-ink">
            {t('smartTable.code.title')}
          </h2>
          <Badge variant="ok" size="xs" dot>
            {t('smartTable.code.live')}
          </Badge>
          <span
            data-testid="st-code-meta"
            className="font-mono text-[10px] tabular-nums text-faint"
          >
            {t('smartTable.code.meta', { lines: lineCount, chars: charCount })}
          </span>
        </div>
      </div>

      <div className="thin-scroll relative max-h-[420px] overflow-auto bg-canvas">
        <div className="flex min-w-max">
          <div
            aria-hidden="true"
            className="sticky left-0 z-[1] shrink-0 select-none border-r border-line bg-canvas px-2 py-2.5 text-right font-mono text-[10.5px] leading-[19px] text-faint"
          >
            {lines.map((_, index) => (
              <div key={index}>{index + 1}</div>
            ))}
          </div>
          <pre
            ref={codeRef}
            data-testid="st-code"
            tabIndex={0}
            role="region"
            aria-label={t('smartTable.code.aria')}
            className={cn(
              'm-0 min-w-0 flex-1 whitespace-pre px-3 py-2.5 font-mono text-[11.5px] leading-[19px] text-ink',
              CODE_FOCUS_CLASS,
            )}
          >
            {latex}
          </pre>
        </div>
      </div>

      <div className="flex items-start gap-1.5 border-t border-line px-3 py-2 text-[10.5px] leading-relaxed text-muted">
        <Info className="mt-[2px] h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
        <span>{t('smartTable.code.targetHint')}</span>
      </div>
    </section>
  );
}
