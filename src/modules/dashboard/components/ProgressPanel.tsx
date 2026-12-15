import type { ReactNode } from 'react';
import { CalendarClock, Gauge, Info, Target } from 'lucide-react';
import { ProgressBar } from '@/components/ui';
import { fieldLabel } from '@/data/taxonomy';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { daysUntil, formatNumber } from '@/lib/format';
import type { Experiment, Project } from '@/types';
import { ProgressRing, StatusBadge } from './atoms';
import { DashboardPanel, PanelFooter, PanelHeader } from './Panel';
import { PROJECT_STATUS_META, clampPct } from '../helpers';

interface ProgressPanelProps {
  project: Project;
  venueLabel: string | null;
  deadline?: string;
  sections: number;
  figures: number;
  tables: number;
  references: number;
  citedReferences: number;
  experiments: Experiment[];
}

export function ProgressPanel({
  project,
  venueLabel,
  deadline,
  sections,
  figures,
  tables,
  references,
  citedReferences,
  experiments,
}: ProgressPanelProps) {
  const { t, locale } = useI18n();
  const statusMeta = PROJECT_STATUS_META[project.status];
  const progress = clampPct(project.progress);
  const wordPct = project.targetWords > 0 ? clampPct((project.wordCount / project.targetWords) * 100) : 0;
  const days = daysUntil(deadline);

  const deadlineText =
    days === null
      ? t('dashboard.progress.noDeadline')
      : days < 0
        ? t('dashboard.progress.closed', { days: Math.abs(days) })
        : days === 0
          ? t('dashboard.progress.dueToday')
          : t('dashboard.progress.deadline', { days });
  const deadlineTone =
    days === null ? 'text-muted' : days < 0 ? 'text-danger' : days <= 7 ? 'text-danger' : days <= 30 ? 'text-warn' : 'text-muted';

  const doneExps = experiments.filter((exp) => exp.status === 'completed').length;
  const runningExps = experiments.filter((exp) => exp.status === 'running').length;
  const totalExps = experiments.length;

  const expSub =
    runningExps > 0
      ? t('dashboard.progress.experimentsSub', { running: runningExps })
      : totalExps > 0
        ? t('dashboard.progress.experimentsAllDone')
        : t('dashboard.progress.experimentsNone');

  const cells: Array<{ key: string; label: string; value: ReactNode; sub: string }> = [
    {
      key: 'sections',
      label: t('dashboard.progress.sections'),
      value: sections,
      sub: t('dashboard.progress.sectionsSub'),
    },
    {
      key: 'figures',
      label: t('dashboard.progress.figuresTables'),
      value: (
        <>
          {figures}
          <span className="text-faint"> / </span>
          {tables}
        </>
      ),
      sub: t('dashboard.progress.figuresTablesSub'),
    },
    {
      key: 'references',
      label: t('dashboard.progress.references'),
      value: references,
      sub: t('dashboard.progress.referencesSub', { count: citedReferences }),
    },
    {
      key: 'experiments',
      label: t('dashboard.progress.experiments'),
      value: (
        <>
          {doneExps}
          <span className="text-faint"> / </span>
          {totalExps}
        </>
      ),
      sub: expSub,
    },
  ];

  return (
    <DashboardPanel data-testid="dashboard-progress">
      <PanelHeader
        icon={Gauge}
        tone="accent"
        title={t('dashboard.progress.title')}
        demo={t('dashboard.progress.demo')}
        demoTooltip={t('dashboard.demo.tooltip')}
      />
      <div className="flex flex-1 flex-col gap-3.5 px-4 py-3.5">
        <div className="flex items-center gap-4">
          <ProgressRing value={progress} size={88} label={t('dashboard.progress.overall')}>
            <span className="text-[19px] font-semibold leading-none tabular-nums tracking-[-0.02em] text-ink">
              {progress}%
            </span>
            <span className="mt-1 text-[9px] font-medium leading-none text-faint">
              {t('dashboard.progress.overall')}
            </span>
          </ProgressRing>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge label={t(statusMeta.key)} variant={statusMeta.variant} />
              <span className="text-[10px] text-faint">{fieldLabel(project.field, locale)}</span>
            </div>
            <div className={cn('mt-2 flex items-start gap-1.5 text-[11.5px] font-medium leading-snug', deadlineTone)}>
              <CalendarClock className="mt-[1px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{deadlineText}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-muted">
              <Target className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
              <span className="truncate">{venueLabel ?? t('dashboard.hero.noVenue')}</span>
            </div>
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[10.5px] font-medium text-muted">{t('dashboard.progress.words')}</span>
            <span className="whitespace-nowrap text-[11px] tabular-nums text-muted">
              <span className="text-[13px] font-semibold text-ink">{formatNumber(project.wordCount, locale)}</span>
              <span className="text-faint"> / {formatNumber(project.targetWords, locale)} </span>
              <span className="text-[10px] text-faint">{t('dashboard.progress.unit')}</span>
            </span>
          </div>
          <ProgressBar
            value={wordPct}
            size="sm"
            className="mt-1.5"
            label={t('dashboard.progress.words') + ' ' + wordPct + '%'}
          />
        </div>

        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line">
          {cells.map((cell) => (
            <div key={cell.key} className="min-w-0 bg-surface px-2.5 py-2">
              <div className="truncate text-[9.5px] font-medium tracking-[0.04em] text-faint">
                {cell.label}
              </div>
              <div className="mt-0.5 flex items-baseline gap-1 text-[15px] font-semibold leading-tight tabular-nums text-ink">
                {cell.value}
              </div>
              <div className="mt-0.5 truncate text-[9.5px] text-muted">{cell.sub}</div>
            </div>
          ))}
        </div>
      </div>
      <PanelFooter>
        <span className="inline-flex items-center gap-1.5">
          <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
          {t('dashboard.progress.footer')}
        </span>
      </PanelFooter>
    </DashboardPanel>
  );
}