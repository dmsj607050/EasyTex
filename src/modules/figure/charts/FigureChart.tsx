import { useId, type Ref } from 'react';
import type { ChartConfig } from '@/types';
import { resolvePaletteColors } from '../figureUtils';
import { resolveSeriesColors, truncateText, wrapSvgText } from './chartMath';
import { BarChart } from './BarChart';
import { LineChart } from './LineChart';
import { ScatterChart } from './ScatterChart';
import { SubplotGrid } from './SubplotGrid';
import { SUBPLOT_WIDTH, getSubplotLayout } from './subplotLayout';
import { ChartEmpty, INK, MUTED, PAPER, SANS, SERIF, Legend, layoutLegend } from './parts';
import type { HoverHandler } from './types';

export interface FigureChartProps {
  config: ChartConfig;
  /** Palette override; defaults to config.palette / the default palette. */
  palette?: string[];
  svgRef?: Ref<SVGSVGElement>;
  interactive?: boolean;
  onHover?: HoverHandler;
  emptyLabel?: string;
  ariaLabel?: string;
  className?: string;
  testId?: string;
  width?: number;
  height?: number;
  idPrefix?: string;
}

/**
 * Publication-style chart canvas: fixed light paper background, dark ink,
 * inline styling only so the serialized SVG rasterizes / exports identically.
 * Single charts use an 800x480 viewBox; subplot grids use 860px width.
 */
export function FigureChart({
  config,
  palette: paletteOverride,
  svgRef,
  interactive = false,
  onHover,
  emptyLabel,
  ariaLabel,
  className,
  testId,
  width,
  height,
  idPrefix = 'et-chart',
}: FigureChartProps) {
  const reactId = useId();
  const prefix = idPrefix + '-' + reactId.replace(/[^a-zA-Z0-9_-]/g, '');
  const isMulti = config.chartType === 'multi';
  const subplots = config.subplots ?? [];
  const W = width ?? (isMulti ? SUBPLOT_WIDTH : 800);
  const palette = resolvePaletteColors(paletteOverride ?? config.palette);
  const resolvedSeries = resolveSeriesColors(config.series, palette);

  const titleFont = 22;
  const subtitleFont = 13.5;
  const titleLines = wrapSvgText(config.title ?? '', W - 80, titleFont, 2, true);
  const subtitleText = truncateText(config.subtitle ?? '', W - 80, subtitleFont);
  const hasTopLegend = !isMulti && Boolean(config.showLegend) && resolvedSeries.length > 0;
  const legendLayout = hasTopLegend
    ? layoutLegend(resolvedSeries, palette, {
        maxWidth: W - 80,
        fontSize: 13.5,
        align: 'center',
        startX: 40,
      })
    : null;

  // ---- Header layout ----
  let cursor = 16;
  const titleLayout = titleLines.map((line) => {
    const baseline = cursor + 22;
    cursor += 27;
    return { line, baseline };
  });
  let subtitleBaseline: number | null = null;
  if (subtitleText) {
    subtitleBaseline = cursor + 13;
    cursor += 19;
  }
  let legendBaseline: number | null = null;
  if (legendLayout) {
    legendBaseline = cursor + 17;
    cursor += 27;
  }
  const hasHeader = titleLines.length > 0 || Boolean(subtitleText);
  const bodyTop = cursor + (hasHeader || Boolean(legendLayout) ? 6 : 0);

  // ---- Body layout ----
  const subplotLayout = isMulti && subplots.length > 0 ? getSubplotLayout(subplots.length, bodyTop, W) : null;
  const H = height ?? (isMulti ? (subplotLayout ? subplotLayout.height : bodyTop + 220) : 480);
  const bodyHeight = Math.max(120, H - bodyTop);

  const chartTitle = (config.title ?? '').trim();
  const aria = ariaLabel || chartTitle || 'Chart';

  const SinglePlot = config.chartType === 'line' ? LineChart : config.chartType === 'scatter' ? ScatterChart : BarChart;

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={'0 0 ' + W + ' ' + H}
      width={W}
      height={H}
      role="img"
      aria-label={aria}
      className={className}
      style={{ display: 'block', width: '100%', height: 'auto' }}
      data-testid={testId}
      data-figure-chart="true"
      data-chart-type={config.chartType}
    >
      <title>{chartTitle || aria}</title>
      <rect x="0" y="0" width={W} height={H} fill={PAPER} />

      {titleLayout.map((entry, index) => (
        <text
          key={'title-' + index}
          x={W / 2}
          y={entry.baseline}
          fontFamily={SERIF}
          fontSize={titleFont}
          fontWeight={700}
          fill={INK}
          textAnchor="middle"
        >
          {entry.line}
        </text>
      ))}
      {subtitleText && subtitleBaseline !== null ? (
        <text
          x={W / 2}
          y={subtitleBaseline}
          fontFamily={SANS}
          fontSize={subtitleFont}
          fill={MUTED}
          textAnchor="middle"
        >
          {subtitleText}
        </text>
      ) : null}
      {legendLayout && legendBaseline !== null ? <Legend layout={legendLayout} baselineY={legendBaseline} fontSize={13.5} /> : null}

      {isMulti ? (
        subplotLayout ? (
          <SubplotGrid
            subplots={subplots}
            layout={subplotLayout}
            palette={palette}
            showGrid={config.showGrid}
            showLegend={config.showLegend}
            interactive={interactive}
            onHover={onHover}
            emptyLabel={emptyLabel}
            idPrefix={prefix}
          />
        ) : (
          <g transform={'translate(0 ' + bodyTop + ')'}>
            <ChartEmpty width={W} height={bodyHeight} label={emptyLabel} />
          </g>
        )
      ) : (
        <g transform={'translate(0 ' + bodyTop + ')'}>
          <SinglePlot
            series={config.series}
            xLabel={config.xLabel ?? ''}
            yLabel={config.yLabel ?? ''}
            showGrid={config.showGrid}
            palette={palette}
            width={W}
            height={bodyHeight}
            interactive={interactive}
            onHover={onHover}
            emptyLabel={emptyLabel}
            idPrefix={prefix}
          />
        </g>
      )}
    </svg>
  );
}
