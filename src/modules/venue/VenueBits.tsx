import type { ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import type { CcfRank, Locale } from '@/types';
import { Badge } from '@/components/ui';
import { fieldLabel } from '@/data/taxonomy';
import { cn } from '@/lib/cn';
import { CCF_VARIANT, URGENCY_BADGE, matchTone, urgencyOf } from './venueUtils';
import { useI18n } from '@/i18n';

/** Small shared building blocks for the Venue Center. */

/** Compact square icon button used for card-level favourite / reminder toggles. */
export const CARD_ICON_BTN =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border border-transparent text-muted transition-colors ' +
  'hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70';

export function CcfBadge({ ccf, className }: { ccf: CcfRank; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={CCF_VARIANT[ccf]} size="xs" className={className} title={t('venue.ccf.hint')}>
      {t('venue.ccf')} {ccf}
    </Badge>
  );
}

export function FieldChips({
  fields,
  locale,
  max = 3,
  size = 'xs',
  className,
}: {
  fields: string[];
  locale: Locale;
  max?: number;
  size?: 'xs' | 'sm';
  className?: string;
}) {
  const { t } = useI18n();
  if (fields.length === 0) return null;
  const shown = fields.slice(0, max);
  const rest = fields.slice(max);
  const allLabel = fields.map((f) => fieldLabel(f, locale)).join(locale === 'zh' ? '、' : ', ');
  return (
    <div
      className={cn('flex flex-wrap items-center gap-1', className)}
      role="group"
      aria-label={t('venue.card.fieldsAria', { fields: allLabel })}
    >
      {shown.map((field) => (
        <span
          key={field}
          className={cn(
            'inline-flex items-center rounded-sm border border-line bg-surface-2/70 font-medium text-muted',
            size === 'xs' ? 'h-[19px] px-1.5 text-[10.5px]' : 'h-[21px] px-2 text-[11px]',
          )}
        >
          {fieldLabel(field, locale)}
        </span>
      ))}
      {rest.length > 0 ? (
        <span
          title={rest.map((f) => fieldLabel(f, locale)).join(locale === 'zh' ? '、' : ', ')}
          className={cn(
            'inline-flex items-center rounded-sm border border-line bg-surface-2/70 font-medium text-faint',
            size === 'xs' ? 'h-[19px] px-1.5 text-[10.5px]' : 'h-[21px] px-2 text-[11px]',
          )}
        >
          {t('venue.field.more', { count: rest.length })}
        </span>
      ) : null}
    </div>
  );
}

export function countdownText(daysLeft: number, t: ReturnType<typeof useI18n>['t']): string {
  if (daysLeft < 0) return t('venue.countdown.closed');
  if (daysLeft === 0) return t('venue.countdown.today');
  if (daysLeft === 1) return t('venue.countdown.inOneDay');
  return t('venue.countdown.inDays', { days: daysLeft });
}

export function CountdownBadge({
  daysLeft,
  className,
  testId,
  prefix,
}: {
  daysLeft: number | null;
  className?: string;
  testId?: string;
  prefix?: ReactNode;
}) {
  const { t } = useI18n();
  if (daysLeft === null) return null;
  const urgency = urgencyOf(daysLeft);
  return (
    <Badge variant={URGENCY_BADGE[urgency]} size="xs" className={className} data-testid={testId}>
      {prefix}
      {countdownText(daysLeft, t)}
    </Badge>
  );
}

export function MatchBadge({ score, reasons, className }: { score: number; reasons: string[]; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge
      variant={matchTone(score)}
      size="xs"
      className={cn('gap-1 tabular-nums', className)}
      title={t('venue.match.hint', { reasons: reasons.join(' · ') })}
    >
      <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
      {t('venue.match.score', { score })}
    </Badge>
  );
}

export function MockMiniTag({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <Badge variant="warn" size="xs" className={className}>
      {children}
    </Badge>
  );
}
