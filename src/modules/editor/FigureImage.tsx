import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { Figure } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';

interface FigureImageProps {
  figure: Figure;
  className?: string;
  imgClassName?: string;
  compact?: boolean;
}

/**
 * Figure asset with a graceful fallback: when an SVG/PNG asset is missing
 * (e.g. before the Figure module has produced it), a labelled placeholder
 * is shown instead of a broken image icon.
 */
export function FigureImage({ figure, className, imgClassName, compact = false }: FigureImageProps) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const src = figure.assetUrl;

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        data-figure-fallback="true"
        role="img"
        aria-label={figure.name}
        className={cn('fig-fallback', compact && 'fig-fallback-compact', className)}
      >
        <ImageOff className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
        <div className="min-w-0">
          <div className="truncate text-[11px] font-medium">{figure.name}</div>
          <div className="truncate text-[10px] opacity-70">{t('editor.preview.figureUnavailable')}</div>
        </div>
      </div>
    );
  }

  return (
    <img
      key={src}
      src={src}
      alt={figure.name}
      draggable={false}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn('block h-auto w-full select-none', imgClassName, className)}
    />
  );
}
