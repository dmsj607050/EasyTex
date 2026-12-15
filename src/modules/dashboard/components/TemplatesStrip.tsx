import { ArrowRight, LayoutTemplate } from 'lucide-react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { PROJECT_TEMPLATES } from '@/lib/projectFactory';
import { useAppStore } from '@/store/useAppStore';
import { ActionLink, DashboardPanel, PanelHeader } from './Panel';

const FEATURED_IDS = ['cvpr', 'neurips', 'ieee'];

export function TemplatesStrip() {
  const { t } = useI18n();
  const setDialog = useAppStore((state) => state.setDialog);
  const templates = FEATURED_IDS.map((id) => PROJECT_TEMPLATES.find((item) => item.id === id)).filter(
    (item): item is NonNullable<typeof item> => Boolean(item),
  );

  return (
    <DashboardPanel data-testid="dashboard-templates-strip">
      <PanelHeader
        icon={LayoutTemplate}
        tone="neutral"
        title={t('dashboard.templates.title')}
        meta={t('dashboard.templates.note')}
        action={
          <ActionLink
            iconRight={ArrowRight}
            onClick={() => setDialog('templates')}
            data-testid="dashboard-templates-all"
          >
            {t('dashboard.templates.all')}
          </ActionLink>
        }
      />
      <div className="grid grid-cols-1 gap-2 p-3 @2xl:grid-cols-3">
        {templates.map((template) => {
          const name = t(template.nameKey);
          return (
            <button
              key={template.id}
              type="button"
              onClick={() => setDialog('templates')}
              data-testid={'dashboard-template-' + template.id}
              aria-label={t('dashboard.templates.aria', { name })}
              className={cn(
                '@container group flex min-w-0 flex-col rounded-md border border-line bg-surface-2/40 p-3 text-left transition-colors',
                'hover:border-accent-line hover:bg-accent-softer',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
              )}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-2.5 @min-[560px]:flex-row @min-[560px]:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <TemplateGlyph columns={template.id === 'neurips' ? 1 : 2} accent={template.accent} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold leading-snug tracking-[-0.005em] text-ink">
                      {name}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted">
                      {t(template.descKey)}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-soft pt-2 text-[10.5px] @min-[560px]:self-stretch @min-[560px]:justify-center @min-[560px]:border-l @min-[560px]:border-t-0 @min-[560px]:pl-3 @min-[560px]:pt-0">
                  <span className="font-medium text-accent">{t('dashboard.templates.use')}</span>
                  <ArrowRight
                    className="h-3 w-3 text-accent transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </DashboardPanel>
  );
}

function TemplateGlyph({ columns, accent }: { columns: 1 | 2; accent: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-[42px] w-[34px] shrink-0 flex-col overflow-hidden rounded-[3px] border border-line-strong bg-[var(--paper-bg)] p-[5px] shadow-sm"
    >
      <span className="mb-[4px] h-[3px] w-3/5 rounded-[1px]" style={{ backgroundColor: accent }} />
      <span className="mb-[3px] h-[1.5px] w-4/5 rounded-[1px] bg-[var(--paper-rule)]" />
      {columns === 2 ? (
        <span className="flex flex-1 gap-[3px]">
          {[0, 1].map((col) => (
            <span key={col} className="flex flex-1 flex-col gap-[2px]">
              {[0, 1, 2, 3].map((row) => (
                <span
                  key={row}
                  className={cn(
                    'h-[1.5px] rounded-[1px] bg-[var(--paper-rule)]',
                    row === 3 ? 'w-2/3' : 'w-full',
                  )}
                />
              ))}
            </span>
          ))}
        </span>
      ) : (
        <span className="flex flex-1 flex-col gap-[2px]">
          {[0, 1, 2, 3, 4].map((row) => (
            <span
              key={row}
              className={cn(
                'h-[1.5px] rounded-[1px] bg-[var(--paper-rule)]',
                row === 4 ? 'w-3/5' : 'w-full',
              )}
            />
          ))}
        </span>
      )}
    </span>
  );
}
