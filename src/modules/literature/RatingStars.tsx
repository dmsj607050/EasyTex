import { useCallback } from 'react';
import { Star } from 'lucide-react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { toastSuccess } from '@/store/useToastStore';

interface RatingStarsProps {
  value?: number;
  onChange: (next: number | undefined) => void;
  showValue?: boolean;
}

/** 1–5 star rating used in the reader header and the Notes panel. Clicking the current star clears it. */
export function RatingStars({ value, onChange, showValue = false }: RatingStarsProps) {
  const { t } = useI18n();
  const current = value && value > 0 ? Math.min(5, Math.round(value)) : 0;

  const handleClick = useCallback(
    (star: number) => {
      const next = current === star ? undefined : star;
      onChange(next);
      if (next === undefined) {
        toastSuccess(t('literature.toast.ratingCleared'));
      } else {
        toastSuccess(t('literature.toast.ratingUpdated'), t('literature.toast.ratingDesc', { rating: next }));
      }
    },
    [current, onChange, t],
  );

  return (
    <div
      className="inline-flex items-center gap-0.5"
      role="group"
      aria-label={t('literature.reader.ratingLabel')}
      data-testid="lit-rating"
    >
      {[1, 2, 3, 4, 5].map((star) => {
        const filled = star <= current;
        const isCurrent = star === current;
        return (
          <button
            key={star}
            type="button"
            data-testid={`lit-star-${star}`}
            aria-label={t('literature.reader.rateStar', { n: star })}
            aria-pressed={isCurrent}
            title={isCurrent ? t('literature.reader.clearRating') : t('literature.reader.rateStar', { n: star })}
            onClick={() => handleClick(star)}
            className="group inline-flex h-7 w-6 items-center justify-center rounded-sm transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <Star
              className={cn(
                'h-[15px] w-[15px] transition-colors',
                filled ? 'fill-warn text-warn' : 'text-faint group-hover:text-warn',
              )}
              aria-hidden="true"
            />
          </button>
        );
      })}
      {showValue && current > 0 ? (
        <span className="ml-1 text-[11px] tabular-nums text-muted">
          {t('literature.reader.ratingValue', { rating: current })}
        </span>
      ) : null}
    </div>
  );
}
