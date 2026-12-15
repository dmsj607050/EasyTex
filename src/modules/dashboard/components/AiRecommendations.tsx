import { useMemo } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  CalendarClock,
  CheckCheck,
  FlaskConical,
  Image as ImageIcon,
  Info,
  ListTodo,
  PanelRightOpen,
  PenLine,
  Sparkles,
  Table2,
  Target,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { navigateTo, openMainEditor, openTableTab } from '@/lib/navigation';
import { toastInfo } from '@/store/useToastStore';
import type { Experiment, Figure, PaperTable, Project, Reference, Task, Term, Venue } from '@/types';
import { openAiPanel, sendAiPrompt } from '../aiBridge';
import type { RecAction, RecIcon, RecTone } from '../recs';
import { buildRecommendations } from '../recs';
import { DashboardPanel, PANEL_TONE_STYLES, PanelFooter, PanelHeader } from './Panel';

const REC_ICONS: Record<RecIcon, LucideIcon> = {
  terms: BookMarked,
  task: ListTodo,
  overdue: CalendarClock,
  table: Table2,
  experiment: FlaskConical,
  next: Sparkles,
  writingEmpty: PenLine,
  venueUnset: Target,
  termsEmpty: BookMarked,
  refsEmpty: BookOpen,
  figureEmpty: ImageIcon,
  allDone: CheckCheck,
};

const REC_TONE_CLASS: Record<RecTone, string> = {
  accent: PANEL_TONE_STYLES.accent,
  teal: PANEL_TONE_STYLES.teal,
  violet: PANEL_TONE_STYLES.violet,
  warn: PANEL_TONE_STYLES.warn,
  info: PANEL_TONE_STYLES.info,
};

interface AiRecommendationsProps {
  project: Project;
  tasks: Task[];
  terms: Term[];
  tables: PaperTable[];
  experiments: Experiment[];
  references: Reference[];
  figures: Figure[];
  venues: Venue[];
}

export function AiRecommendations({
  project,
  tasks,
  terms,
  tables,
  experiments,
  references,
  figures,
  venues,
}: AiRecommendationsProps) {
  const { t, locale } = useI18n();

  const recommendations = useMemo(
    () =>
      buildRecommendations({
        project,
        tasks,
        terms,
        tables,
        experiments,
        references,
        figures,
        venues,
        locale,
        t,
      }),
    [project, tasks, terms, tables, experiments, references, figures, venues, locale, t],
  );

  const runAction = (action: RecAction) => {
    if (action.kind === 'ai') {
      sendAiPrompt(action.prompt, action.quickActionId);
      toastInfo(t('dashboard.ai.sentTitle'), t('dashboard.ai.sentDesc'));
      return;
    }
    if (action.kind === 'table') {
      openTableTab(project.id, action.tableId);
      return;
    }
    if (action.target === 'editor') openMainEditor(project.id);
    else navigateTo(action.target);
  };

  const handleOpenAi = () => {
    const { wasOpen } = openAiPanel();
    if (wasOpen) toastInfo(t('dashboard.ai.alreadyOpen'), t('dashboard.ai.alreadyOpenDesc'));
  };

  return (
    <DashboardPanel data-testid="dashboard-ai-recs">
      <PanelHeader
        icon={Sparkles}
        tone="accent"
        title={t('dashboard.ai.title')}
        subtitle={t('dashboard.ai.subtitle')}
        demo={t('dashboard.ai.demo')}
        demoTooltip={t('dashboard.demo.tooltip')}
        action={
          <Button
            size="xs"
            variant="subtle"
            icon={PanelRightOpen}
            onClick={handleOpenAi}
            data-testid="dashboard-ai-open"
          >
            {t('dashboard.ai.open')}
          </Button>
        }
      />

      <div className="grid flex-1 grid-cols-1 content-start gap-2 p-3 @xl:grid-cols-2">
        {recommendations.map((rec) => {
          const Icon = REC_ICONS[rec.icon];
          const isAi = rec.primary.action.kind === 'ai';
          const secondary = rec.secondary;
          return (
            <article
              key={rec.id}
              data-testid={'dashboard-ai-rec-' + rec.id}
              className="flex min-w-0 flex-col rounded-md border border-line bg-surface-2/40 p-3 transition-colors hover:border-line-strong hover:bg-surface-2/70"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-[1px] grid h-7 w-7 shrink-0 place-items-center rounded-md border',
                    REC_TONE_CLASS[rec.tone],
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-[12.5px] font-semibold leading-snug tracking-[-0.005em] text-ink">
                    {rec.title}
                  </h3>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-muted [text-wrap:pretty]">
                    {rec.reason}
                  </p>
                </div>
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5 pl-[38px]">
                <Button
                  size="xs"
                  variant={isAi ? 'subtle' : 'secondary'}
                  icon={isAi ? Sparkles : ArrowUpRight}
                  onClick={() => runAction(rec.primary.action)}
                  data-testid={'dashboard-ai-rec-' + rec.id + '-cta'}
                >
                  {rec.primary.label}
                </Button>
                {secondary ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    iconRight={ArrowRight}
                    onClick={() => runAction(secondary.action)}
                    data-testid={'dashboard-ai-rec-' + rec.id + '-secondary'}
                  >
                    {secondary.label}
                  </Button>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>

      <PanelFooter>
        <span className="inline-flex items-start gap-1.5">
          <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{t('dashboard.ai.footer')}</span>
        </span>
        <span className="shrink-0 text-[10px] text-faint">{t('dashboard.progress.demo')}</span>
      </PanelFooter>
    </DashboardPanel>
  );
}
