import type { ChartSeries } from '@/types';

export interface HoverInfo {
  text: string;
  clientX: number;
  clientY: number;
}

export type HoverHandler = (info: HoverInfo | null) => void;

export interface ChartPlotProps {
  series: ChartSeries[];
  xLabel?: string;
  yLabel?: string;
  showGrid: boolean;
  palette: string[];
  width: number;
  height: number;
  compact?: boolean;
  interactive?: boolean;
  onHover?: HoverHandler;
  emptyLabel?: string;
  idPrefix: string;
}

export interface PlotBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AxisTick {
  pos: number;
  label: string;
}
