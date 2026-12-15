import { useEffect, useRef, useState, type Ref } from 'react';
import { ImageOff } from 'lucide-react';
import type { ChartConfig, Figure } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { FigureChart } from '../charts';
import type { HoverInfo } from '../charts';

export interface PaperPreviewProps {
  figure: Figure;
  chartConfig: ChartConfig | null;
  chartRef?: Ref<SVGSVGElement>;
  interactive?: boolean;
  large?: boolean;
  testId?: string;
}

/**
 * Fixed light-paper preview used for both the editor canvas and the enlarged
 * modal. The figure is rendered at its layout width (widthPct) while the
 * caption spans the full paper column.
 */
export function PaperPreview({ figure, chartConfig, chartRef, interactive = false, large = false, testId }: PaperPreviewProps) {
  const { t } = useI18n();
  const wrapperRef = useRef<HTMLElement | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [tooltip, setTooltip] = useState<{ x: number; y: number; text: string } | null>(null);

  useEffect(() => {
    setImgFailed(false);
  }, [figure.assetUrl, figure.id]);

  useEffect(() => {
    setTooltip(null);
  }, [figure.id]);

  const widthPct = Math.min(100, Math.max(35, Math.round(figure.widthPct || 90)));
  const caption = (figure.caption ?? '').trim();
  const hasChart = Boolean(chartConfig);
  const hasAsset = Boolean(figure.assetUrl) && !hasChart;
  const chartTitle = chartConfig ? (chartConfig.title || '').trim() : '';
  const chartAria = t('figure.chart.aria', { title: chartTitle || figure.name || t('figure.chart.untitled') });

  const handleHover = (info: HoverInfo | null) => {
    if (!info) {
      setTooltip(null);
      return;
    }
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTooltip({ x: info.clientX - rect.left, y: info.clientY - rect.top, text: info.text });
  };

  return (
    <figure
      ref={wrapperRef}
      className={cn('figure-paper relative m-0 min-w-0', large && 'figure-paper-large')}
      data-testid={testId ?? 'figure-preview'}
      data-figure-id={figure.id}
    >
      <div className="mx-auto min-w-0" style={{ width: widthPct + '%' }}>
        {hasChart && chartConfig ? (
          <FigureChart
            config={chartConfig}
            svgRef={chartRef}
            interactive={interactive}
            onHover={interactive ? handleHover : undefined}
            emptyLabel={t('figure.chart.empty')}
            ariaLabel={chartAria}
            testId="figure-chart-svg"
          />
        ) : hasAsset && !imgFailed ? (
          <img
            src={figure.assetUrl}
            alt={figure.name}
            draggable={false}
            onError={() => setImgFailed(true)}
            data-testid="figure-asset-image"
            style={{
              display: 'block',
              width: '100%',
              height: 'auto',
              maxHeight: large ? '68vh' : 540,
              objectFit: 'contain',
            }}
          />
        ) : hasAsset && imgFailed ? (
          <div
            className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-[#d8d3c5] bg-[#f6f3ec] px-4 py-10 text-center"
            data-testid="figure-missing-asset"
            role="img"
            aria-label={t('figure.editor.missingAsset')}
          >
            <ImageOff className="h-6 w-6 text-[#8a8f98]" aria-hidden="true" />
            <p className="text-[12.5px] font-semibold text-[#3f4652]">{t('figure.editor.missingAsset')}</p>
            <p className="max-w-sm text-[11px] leading-relaxed text-[#6a707b]">{t('figure.editor.missingAssetHint')}</p>
          </div>
        ) : (
          <div
            className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-[#d8d3c5] bg-[#f6f3ec] px-4 py-10 text-center"
            data-testid={figure.kind === 'chart' ? 'figure-no-chart' : 'figure-missing-asset'}
            role="img"
            aria-label={figure.kind === 'chart' ? t('figure.editor.noChartData') : t('figure.editor.missingAsset')}
          >
            <ImageOff className="h-6 w-6 text-[#8a8f98]" aria-hidden="true" />
            <p className="text-[12.5px] font-semibold text-[#3f4652]">
              {figure.kind === 'chart' ? t('figure.editor.noChartData') : t('figure.editor.missingAsset')}
            </p>
            <p className="max-w-sm text-[11px] leading-relaxed text-[#6a707b]">
              {figure.kind === 'chart' ? t('figure.editor.noChartDataHint') : t('figure.editor.missingAssetHint')}
            </p>
          </div>
        )}
      </div>

      <figcaption
        className={cn('figure-paper-caption mt-4 border-t border-[#e7e2d6] pt-3', !caption && 'figure-paper-caption-empty')}
        data-testid="figure-preview-caption"
      >
        {caption || t('figure.preview.noCaption')}
      </figcaption>

      {tooltip ? (
        <div
          className="figure-preview-tooltip pointer-events-none absolute z-20"
          role="tooltip"
          aria-hidden="true"
          style={{ left: tooltip.x, top: tooltip.y, transform: 'translate(-50%, calc(-100% - 10px))' }}
        >
          {tooltip.text}
        </div>
      ) : null}
    </figure>
  );
}
