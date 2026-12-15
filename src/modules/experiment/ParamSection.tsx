import { CircleAlert, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Badge, Button, IconButton } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ExperimentDraftActions, ParamDraftRow } from './useExperimentDraft';

type ParamActions = Pick<
  ExperimentDraftActions,
  'addParam' | 'removeParam' | 'changeParamKey' | 'changeParamValue' | 'blurParamKey' | 'blurParamValue'
>;

interface ParamSectionProps {
  rows: ParamDraftRow[];
  autoFocusKey: string | null;
  hasIncomplete: boolean;
  actions: ParamActions;
}

/** Editable key / value rows for hyperparameters and run configuration. */
export function ParamSection({ rows, autoFocusKey, hasIncomplete, actions }: ParamSectionProps) {
  const { t } = useI18n();
  return (
    <section
      className="panel-card overflow-hidden"
      data-testid="exp-params"
      aria-labelledby="exp-params-heading"
    >
      <header className="flex items-start justify-between gap-3 border-b border-line px-3.5 py-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-teal">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="exp-params-heading" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                {t('experiment.params.title')}
              </h2>
              <Badge variant="neutral" size="xs" className="tabular-nums">
                {rows.length}
              </Badge>
            </div>
            <p className="mt-1 max-w-[52ch] text-[11px] leading-relaxed text-muted">{t('experiment.params.desc')}</p>
          </div>
        </div>
        <Button
          variant="subtle"
          size="xs"
          icon={Plus}
          onClick={actions.addParam}
          data-testid="exp-add-param"
        >
          {t('experiment.params.add')}
        </Button>
      </header>

      <div className="px-3.5 py-3">
        {rows.length === 0 ? (
          <div className="rounded-md border border-dashed border-line-strong bg-surface-2/40 px-3 py-4 text-center">
            <p className="text-[11.5px] leading-relaxed text-muted">{t('experiment.params.empty')}</p>
          </div>
        ) : (
          <>
            <div className="exp-param-grid mb-1 px-0.5" aria-hidden="true">
              <span className="eyebrow text-[9.5px]">{t('experiment.params.colKey')}</span>
              <span className="eyebrow text-[9.5px]">{t('experiment.params.colValue')}</span>
              <span />
            </div>
            <div className="space-y-1.5">
              {rows.map((row, index) => {
                const position = index + 1;
                const keyInvalid = row.touched && !row.keyName.trim();
                const keyName = row.keyName.trim();
                const removeLabel = keyName
                  ? t('experiment.params.remove', { key: keyName })
                  : t('experiment.params.removeUnnamed', { index: position });
                return (
                  <div
                    key={row.key}
                    className="exp-param-grid"
                    data-testid={`exp-param-row-${index}`}
                    data-param-key={keyName || undefined}
                  >
                    <input
                      type="text"
                      className="exp-field"
                      value={row.keyName}
                      placeholder={t('experiment.params.keyPlaceholder')}
                      aria-label={`${t('experiment.params.colKey')} ${position}`}
                      aria-invalid={keyInvalid || undefined}
                      autoFocus={autoFocusKey === row.key}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid={`exp-param-key-${index}`}
                      onChange={(event) => actions.changeParamKey(row.key, event.target.value)}
                      onBlur={() => actions.blurParamKey(row.key)}
                    />
                    <input
                      type="text"
                      className="exp-field"
                      value={row.value}
                      placeholder={t('experiment.params.valuePlaceholder')}
                      aria-label={`${t('experiment.params.colValue')} ${position}`}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid={`exp-param-value-${index}`}
                      onChange={(event) => actions.changeParamValue(row.key, event.target.value)}
                      onBlur={() => actions.blurParamValue(row.key)}
                    />
                    <IconButton
                      label={removeLabel}
                      icon={Trash2}
                      size="sm"
                      variant="ghost"
                      className="text-muted hover:bg-danger-soft hover:text-danger"
                      data-testid={`exp-param-remove-${index}`}
                      onClick={() => actions.removeParam(row.key)}
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}
        {rows.length > 0 && hasIncomplete ? (
          <p className="mt-2 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-warn" role="status">
            <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t('experiment.params.incompleteHint')}</span>
          </p>
        ) : null}
      </div>
    </section>
  );
}
