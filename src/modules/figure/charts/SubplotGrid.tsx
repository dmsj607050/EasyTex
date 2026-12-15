import type { ChartSubplot } from '@/types';
import { approxTextWidth, resolveSeriesColors, truncateText } from './chartMath';
import { BarChart } from './BarChart';
import { LineChart } from './LineChart';
import { ScatterChart } from './ScatterChart';
import { INK, Legend, SANS, layoutLegend } from './parts';
import type { HoverHandler } from './types';
import type { SubplotLayout } from './subplotLayout';

export interface SubplotGridProps {
  subplots: ChartSubplot[];
  layout: SubplotLayout;
  palette: string[];
  showGrid: boolean;
  showLegend: boolean;
  interactive?: boolean;
  onHover?: HoverHandler;
  emptyLabel?: string;
  idPrefix: string;
}

/** Renders a 1–4 panel grid with per-panel titles, legends, axes and marks. */
export function SubplotGrid({
  subplots,
  layout,
  palette,
  showGrid,
  showLegend,
  interactive,
  onHover,
  emptyLabel,
  idPrefix,
}: SubplotGridProps) {
  const titleFont = 15;
  const legendFont = 11.5;

  return (
    <g>
      {subplots.map((subplot, index) => {
        const cell = layout.cells[index] ?? layout.cells[layout.cells.length - 1];
        if (!cell) return null;
        const letter = String.fromCharCode(97 + (index % 26));
        const resolved = resolveSeriesColors(subplot.series, palette);
        const titleText = (subplot.title ?? '').trim();
        const legendLayout =
          showLegend && resolved.length > 0
            ? layoutLegend(resolved, palette, {
                maxWidth: cell.w,
                fontSize: legendFont,
                align: 'right',
                startX: cell.x,
                maxLabelWidth: 150,
              })
            : null;
        const inlineLegend = !legendLayout || legendLayout.totalWidth <= cell.w * 0.52;
        const legendW = inlineLegend && legendLayout ? legendLayout.totalWidth : 0;

        let titleBaseline = cell.y + 17;
        let plotTop = cell.y + 32;
        let legendBaseline = titleBaseline;
        if (legendLayout && !inlineLegend) {
          titleBaseline = cell.y + 16;
          legendBaseline = cell.y + 37;
          plotTop = cell.y + 45;
        } else if (legendLayout) {
          titleBaseline = cell.y + 17;
          legendBaseline = titleBaseline;
          plotTop = cell.y + 32;
        } else if (titleText) {
          plotTop = cell.y + 30;
        } else {
          plotTop = cell.y + 10;
        }

        const prefix = '(' + letter + ') ';
        const prefixW = approxTextWidth(prefix, titleFont);
        const titleMaxW = Math.max(40, cell.w - legendW - 16);
        const shownTitle = titleText ? prefix + truncateText(titleText, Math.max(26, titleMaxW - prefixW), titleFont) : '(' + letter + ')';
        const chartHeight = Math.max(80, cell.h - (plotTop - cell.y));
        const hoverHandler: HoverHandler | undefined = onHover
          ? (info) => onHover(info ? { ...info, text: '(' + letter + ') ' + info.text } : null)
          : undefined;

        const common = {
          xLabel: subplot.xLabel ?? '',
          yLabel: subplot.yLabel ?? '',
          showGrid,
          palette,
          width: cell.w,
          height: chartHeight,
          compact: true,
          interactive,
          onHover: hoverHandler,
          emptyLabel,
          idPrefix: idPrefix + '-sp-' + index,
        };

        return (
          <g key={subplot.id || 'subplot-' + index}>
            <text x={cell.x} y={titleBaseline} fontFamily={SANS} fontSize={titleFont} fontWeight={600} fill={INK}>
              {shownTitle}
            </text>
            {legendLayout ? <Legend layout={legendLayout} baselineY={legendBaseline} fontSize={legendFont} /> : null}
            <g transform={'translate(' + cell.x + ' ' + plotTop + ')'}>
              {subplot.chartType === 'line' ? (
                <LineChart {...common} series={subplot.series} />
              ) : subplot.chartType === 'scatter' ? (
                <ScatterChart {...common} series={subplot.series} />
              ) : (
                <BarChart {...common} series={subplot.series} />
              )}
            </g>
          </g>
        );
      })}
    </g>
  );
}
