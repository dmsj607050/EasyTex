import { useMemo } from 'react';
import { cn } from '@/lib/cn';
import { renderKatexHtml } from './latexInline';

interface KatexSpanProps {
  tex: string;
  displayMode?: boolean;
  className?: string;
}

/** Render a LaTeX math expression with KaTeX (safe, local, no network). */
export function KatexSpan({ tex, displayMode = false, className }: KatexSpanProps) {
  const html = useMemo(() => renderKatexHtml(tex, displayMode), [tex, displayMode]);
  return (
    <span
      className={cn(displayMode ? 'ed-katex ed-katex-display' : 'ed-katex', className)}
      data-display={displayMode ? 'true' : undefined}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
