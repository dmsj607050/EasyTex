import { ChevronDown, Link2, Pencil, Trash2 } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import type { Reference, Term, TermStatus } from '@/types';
import { TERM_STATUSES, termLabel } from './utils';

interface TermRowProps {
  term: Term;
  linkedRef?: Reference;
  highlighted: boolean;
  onStatusChange: (term: Term, next: TermStatus) => void;
  onEdit: (term: Term) => void;
  onDelete: (term: Term) => void;
}

const statusTone: Record<TermStatus, string> = {
  approved: 'border-ok/30 bg-ok-soft text-ok hover:border-ok/55',
  pending: 'border-warn/30 bg-warn-soft text-warn hover:border-warn/55',
  needs_review: 'border-danger/30 bg-danger-soft text-danger hover:border-danger/55',
};

export function TermRow({ term, linkedRef, highlighted, onStatusChange, onEdit, onDelete }: TermRowProps) {
  const { t } = useI18n();
  const label = termLabel(term);
  const abbr = term.abbr && term.abbr !== '—' ? term.abbr : '';

  return (
    <tr
      data-testid={`term-row-${term.id}`}
      className={cn(
        'border-b border-line-soft align-top transition-colors duration-500 hover:bg-surface-2/50',
        highlighted && 'bg-accent-softer',
      )}
    >
      <td className="px-3.5 py-2.5 lg:px-4">
        <div className="min-w-0">
          {term.zh ? <p className="break-words text-[12.5px] font-medium leading-snug text-ink">{term.zh}</p> : null}
          {term.en ? (
            <p className={cn('break-words text-[11.5px] leading-snug text-muted', term.zh && 'mt-1')}>{term.en}</p>
          ) : null}
          {!term.zh && !term.en ? <span className="text-[11px] text-faint">—</span> : null}
        </div>
      </td>

      <td className="px-2 py-2.5">
        {abbr ? (
          <span className="mono inline-flex h-[20px] items-center rounded-sm border border-line bg-surface-2 px-1.5 text-[10.5px] leading-none text-ink-2">
            {abbr}
          </span>
        ) : (
          <span className="text-[11px] text-faint">—</span>
        )}
      </td>

      <td className="px-2 py-2.5">
        {term.sourcePaper ? (
          <span
            className="flex min-w-0 items-start gap-1 text-[11.5px] leading-snug text-muted"
            title={linkedRef ? t('literature.terms.linkedRef', { title: linkedRef.title }) : term.sourcePaper}
          >
            {linkedRef ? <Link2 className="mt-[2px] h-3 w-3 shrink-0 text-faint" aria-hidden="true" /> : null}
            <span className="line-clamp-2 min-w-0 break-words">{term.sourcePaper}</span>
          </span>
        ) : (
          <span className="text-[11px] text-faint">—</span>
        )}
      </td>

      <td className="px-2 py-2.5">
        {term.note ? (
          <p className="line-clamp-2 break-words text-[11.5px] leading-snug text-muted" title={term.note}>
            {term.note}
          </p>
        ) : (
          <span className="text-[11px] text-faint">—</span>
        )}
      </td>

      <td className="px-2 py-2.5">
        <span className="relative inline-flex w-full max-w-[108px]">
          <select
            data-testid={`term-status-${term.id}`}
            value={term.status}
            onChange={(event) => onStatusChange(term, event.target.value as TermStatus)}
            aria-label={t('literature.terms.updateStatusAria', { term: label })}
            title={t('literature.terms.updateStatusAria', { term: label })}
            className={cn(
              'h-[24px] w-full cursor-pointer appearance-none rounded-full border pl-2 pr-5 text-[10.5px] font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
              statusTone[term.status],
            )}
          >
            {TERM_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`literature.terms.status.${status}`)}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 opacity-70"
            aria-hidden="true"
          />
        </span>
      </td>

      <td className="px-2 py-2.5">
        <div className="flex items-center justify-end gap-0.5">
          <IconButton
            label={t('literature.terms.editAria', { term: label })}
            icon={Pencil}
            size="sm"
            data-testid={`term-edit-${term.id}`}
            onClick={() => onEdit(term)}
            className="text-muted hover:bg-surface-2 hover:text-accent"
          />
          <IconButton
            label={t('literature.terms.deleteAria', { term: label })}
            icon={Trash2}
            size="sm"
            data-testid={`term-delete-${term.id}`}
            onClick={() => onDelete(term)}
            className="text-muted hover:bg-danger-soft hover:text-danger"
          />
        </div>
      </td>
    </tr>
  );
}
