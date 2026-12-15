import { useEffect, useState } from 'react';
import { Braces, Copy, Info, LayoutGrid, Trash2, Type } from 'lucide-react';
import type { Figure } from '@/types';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui';
import { buildLatexSnippet, deriveLayoutSummary } from '../figureUtils';
import { CardSection, Field } from './Fields';

export interface FigurePropertiesProps {
  figure: Figure;
  isDemo: boolean;
  onPatch: (patch: Partial<Figure>) => void;
  onOpenLayout: () => void;
  onCopyLatex: () => void;
  onRequestDelete: () => void;
}

const PLACEMENTS: Figure['placement'][] = ['t', 'htbp', 'b', 'h', 'H'];
const PLACEMENT_KEYS: Record<Figure['placement'], string> = {
  t: 'figure.props.placementT',
  htbp: 'figure.props.placementHtbp',
  b: 'figure.props.placementB',
  h: 'figure.props.placementH',
  H: 'figure.props.placementHExact',
};

/** Caption, LaTeX properties, layout summary, LaTeX snippet and delete action. */
export function FigureProperties({ figure, isDemo, onPatch, onOpenLayout, onCopyLatex, onRequestDelete }: FigurePropertiesProps) {
  const { t } = useI18n();
  const [tagsText, setTagsText] = useState(() => (figure.tags ?? []).join(', '));

  useEffect(() => {
    setTagsText((figure.tags ?? []).join(', '));
  }, [figure.id]);

  const layout = deriveLayoutSummary(figure);
  const widthPct = Math.min(100, Math.max(35, Math.round(figure.widthPct || 90)));
  const slotLabel =
    layout.slot === 'middle' ? t('figure.props.slotMiddle') : layout.slot === 'bottom' ? t('figure.props.slotBottom') : t('figure.props.slotTop');
  const spanLabel = layout.span === 'double' ? t('figure.props.spanDouble') : t('figure.props.spanSingle');
  const columnLabel = layout.span === 'double' ? '—' : layout.column === 'right' ? t('figure.props.columnRight') : t('figure.props.columnLeft');
  const snippet = buildLatexSnippet(figure);
  const columns = figure.columns === 'double' ? 'double' : 'single';
  const placement = figure.placement && PLACEMENTS.includes(figure.placement) ? figure.placement : 'htbp';

  const handleTagsChange = (value: string) => {
    setTagsText(value);
    const parsed = Array.from(
      new Set(
        value
          .split(/[,，]/)
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    );
    onPatch({ tags: parsed });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-testid="figure-properties">
      <CardSection icon={Type} title={t('figure.props.title')} testId="figure-properties-card">
        <div className="flex flex-col gap-3">
          <Field label={t('figure.props.caption')} htmlFor="figure-prop-caption">
            <textarea
              id="figure-prop-caption"
              value={figure.caption}
              onChange={(event) => onPatch({ caption: event.target.value })}
              placeholder={t('figure.props.captionPlaceholder')}
              rows={4}
              data-testid="figure-caption"
              className="figure-textarea"
            />
          </Field>

          <Field label={t('figure.props.label')} htmlFor="figure-prop-label">
            <input
              id="figure-prop-label"
              type="text"
              value={figure.label}
              onChange={(event) => onPatch({ label: event.target.value })}
              placeholder={t('figure.props.labelPlaceholder')}
              data-testid="figure-label"
              className="figure-input font-mono text-[11.5px]"
            />
          </Field>

          <Field
            label={t('figure.props.width')}
            htmlFor="figure-prop-width"
            trailing={<span data-testid="figure-width-value">{widthPct}%</span>}
            hint={t('figure.props.widthHint')}
          >
            <input
              id="figure-prop-width"
              type="range"
              min={35}
              max={100}
              step={1}
              value={widthPct}
              onChange={(event) => onPatch({ widthPct: Number(event.target.value) })}
              aria-label={t('figure.props.width')}
              aria-valuetext={widthPct + '%'}
              data-testid="figure-width"
              className="figure-range"
            />
          </Field>

          <div className="grid grid-cols-2 gap-2.5">
            <Field label={t('figure.props.columns')} htmlFor="figure-prop-columns">
              <select
                id="figure-prop-columns"
                value={columns}
                onChange={(event) => onPatch({ columns: event.target.value as Figure['columns'] })}
                data-testid="figure-columns"
                className="select-base w-full"
              >
                <option value="single">{t('figure.props.columnsSingle')}</option>
                <option value="double">{t('figure.props.columnsDouble')}</option>
              </select>
            </Field>
            <Field label={t('figure.props.placement')} htmlFor="figure-prop-placement">
              <select
                id="figure-prop-placement"
                value={placement}
                onChange={(event) => {
                  const next = event.target.value as Figure['placement'];
                  onPatch({ placement: next });
                }}
                data-testid="figure-placement"
                className="select-base w-full"
              >
                {PLACEMENTS.map((item) => (
                  <option key={item} value={item}>
                    {t(PLACEMENT_KEYS[item])}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label={t('figure.props.tags')} htmlFor="figure-prop-tags" hint={t('figure.props.tagsHint')}>
            <input
              id="figure-prop-tags"
              type="text"
              value={tagsText}
              onChange={(event) => handleTagsChange(event.target.value)}
              placeholder={t('figure.props.tagsPlaceholder')}
              data-testid="figure-tags"
              className="figure-input"
            />
          </Field>

          {isDemo ? (
            <p className="flex items-start gap-1.5 rounded-md border border-warn/25 bg-warn-soft px-2.5 py-2 text-[10.5px] leading-relaxed text-warn">
              <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t('figure.props.demoNote')}</span>
            </p>
          ) : null}
        </div>
      </CardSection>

      <CardSection icon={LayoutGrid} title={t('figure.props.layout')} testId="figure-layout-card">
        <div className="grid grid-cols-2 gap-1.5" data-testid="figure-layout-summary">
          {[
            { label: t('figure.props.layoutSlot'), value: slotLabel },
            { label: t('figure.props.layoutSpan'), value: spanLabel },
            { label: t('figure.props.layoutColumn'), value: columnLabel },
            { label: t('figure.props.width'), value: widthPct + '%' },
          ].map((item) => (
            <div key={item.label} className="min-w-0 rounded-md border border-line bg-surface-2/40 px-2.5 py-1.5">
              <div className="text-[9.5px] font-medium uppercase tracking-[0.06em] text-faint">{item.label}</div>
              <div className="mt-0.5 truncate text-[11.5px] font-medium text-ink-2">{item.value}</div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[10.5px] leading-relaxed text-faint">{t('figure.props.layoutHint')}</p>
        <Button
          variant="subtle"
          size="sm"
          icon={LayoutGrid}
          onClick={onOpenLayout}
          data-testid="figure-open-layout-props"
          className="mt-2.5 w-full"
        >
          {t('figure.props.openLayout')}
        </Button>
        <div className="mt-3 border-t border-line pt-3">
          <Button
            variant="ghost"
            size="sm"
            icon={Trash2}
            onClick={onRequestDelete}
            data-testid="figure-delete"
            className="w-full justify-start text-muted hover:bg-danger-soft hover:text-danger"
          >
            {t('figure.props.removeFigure')}
          </Button>
        </div>
      </CardSection>

      <CardSection
        icon={Braces}
        title={t('figure.props.latex')}
        testId="figure-latex-card"
        action={
          <Button variant="ghost" size="xs" icon={Copy} onClick={onCopyLatex} data-testid="figure-copy-latex-inline">
            {t('figure.props.copySnippet')}
          </Button>
        }
      >
        <pre className="figure-snippet" data-testid="figure-latex-snippet" tabIndex={0} aria-label={t('figure.props.latex')}>
          {snippet}
        </pre>
        <p className="mt-2 text-[10.5px] leading-relaxed text-faint">{t('figure.props.latexHint')}</p>
      </CardSection>
    </div>
  );
}
