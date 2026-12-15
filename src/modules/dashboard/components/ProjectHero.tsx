import { useState } from 'react';
import type { BadgeVariant } from '@/components/ui';
import { Badge, Button } from '@/components/ui';
import {
  CalendarClock,
  Clock3,
  Image as ImageIcon,
  Info,
  PenLine,
  Target,
} from 'lucide-react';
import { fieldLabel } from '@/data/taxonomy';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { daysUntil, relativeTime } from '@/lib/format';
import type { Figure, Project } from '@/types';
import { AvatarStack } from './atoms';
import { PROJECT_STATUS_META, longDate } from '../helpers';

interface ProjectHeroProps {
  project: Project;
  venueLabel: string | null;
  deadline?: string;
  figure?: Figure;
  abstract?: string;
  onContinue: () => void;
  onViewTargets: () => void;
}

export function ProjectHero({
  project,
  venueLabel,
  deadline,
  figure,
  abstract,
  onContinue,
  onViewTargets,
}: ProjectHeroProps) {
  const { t, locale } = useI18n();
  const statusMeta = PROJECT_STATUS_META[project.status];
  const days = daysUntil(deadline);
  const collaboratorNames = project.collaborators.map((person) => person.name).join(', ');

  let countdown: { label: string; variant: BadgeVariant } | null = null;
  if (deadline && days !== null) {
    if (days < 0) countdown = { label: t('dashboard.hero.closed', { days: Math.abs(days) }), variant: 'danger' };
    else if (days === 0) countdown = { label: t('dashboard.hero.dueToday'), variant: 'warn' };
    else
      countdown = {
        label: t('dashboard.hero.daysLeft', { days }),
        variant: days <= 7 ? 'danger' : days <= 30 ? 'warn' : 'neutral',
      };
  }

  return (
    <section
      data-testid="dashboard-hero"
      className="relative flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-sm"
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-[2px]"
        style={{
          background: 'linear-gradient(90deg, ' + project.color + ' 0%, ' + project.color + '80 26%, transparent 74%)',
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-3 px-4 pb-3.5 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[11px] font-bold leading-none text-[#081120] shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]"
              style={{ backgroundColor: project.color }}
            >
              {project.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="eyebrow">{t('dashboard.hero.current')}</span>
            <Badge variant={statusMeta.variant} size="xs" dot>
              {t(statusMeta.key)}
            </Badge>
          </div>
          <span className="inline-flex items-center gap-1 text-[10.5px] text-faint">
            <Clock3 className="h-3 w-3" aria-hidden="true" />
            {t('dashboard.hero.updated', { time: relativeTime(project.updatedAt, locale) })}
          </span>
        </div>

        <div className="flex min-w-0 items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h2 className="text-[19px] font-semibold leading-tight tracking-[-0.02em] text-ink">
                {project.name}
              </h2>
              <span className="text-[11px] font-medium text-muted">{fieldLabel(project.field, locale)}</span>
            </div>
            <p className="mt-1.5 font-serif text-[14px] leading-[1.5] text-ink-2 [text-wrap:pretty]">
              {project.title}
            </p>
          </div>
          {figure?.assetUrl ? <HeroFigure key={figure.id} figure={figure} /> : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11.5px] text-ink-2">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Target className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span className={cn('truncate', venueLabel ? 'font-medium text-ink-2' : 'text-muted')}>
              {venueLabel ?? t('dashboard.hero.noVenue')}
            </span>
          </span>
          {deadline ? (
            <>
              <span className="h-3 w-px bg-line-strong" aria-hidden="true" />
              <span className="inline-flex items-center gap-1.5 text-muted">
                <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t('dashboard.hero.mockDeadline', { date: longDate(deadline, locale) })}
              </span>
              {countdown ? (
                <Badge variant={countdown.variant} size="xs" dot>
                  {countdown.label}
                </Badge>
              ) : null}
            </>
          ) : (
            <span className="text-faint">· {t('dashboard.hero.noDeadline')}</span>
          )}
        </div>

        {project.tags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {project.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex h-[20px] items-center rounded-sm border border-line bg-surface-2 px-1.5 text-[10px] text-muted"
              >
                {tag}
              </span>
            ))}
          </div>
        ) : null}

        {abstract ? (
          <div className="min-w-0 border-l-2 border-line-strong pl-3">
            <div className="eyebrow">{t('dashboard.hero.abstract')}</div>
            <p
              className="mt-1 line-clamp-2 font-serif text-[11.5px] leading-[1.55] text-muted [text-wrap:pretty]"
              title={abstract}
            >
              {abstract}
            </p>
          </div>
        ) : null}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="md"
              icon={PenLine}
              onClick={onContinue}
              data-testid="dashboard-hero-continue"
            >
              {t('dashboard.actions.continueWriting')}
            </Button>
            <Button
              variant="secondary"
              size="md"
              icon={Target}
              onClick={onViewTargets}
              data-testid="dashboard-hero-view-targets"
            >
              {t('dashboard.actions.viewTargets')}
            </Button>
          </div>
          <div className="flex min-w-0 items-center gap-2" title={collaboratorNames}>
            <AvatarStack collaborators={project.collaborators} max={4} size="sm" ringClass="ring-surface" />
            <span className="truncate text-[10.5px] text-muted">
              {t('dashboard.hero.collaborators', { count: project.collaborators.length })}
            </span>
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1.5 border-t border-line-soft bg-surface-2/50 px-4 py-2 text-[10px] leading-snug text-faint">
        <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t('dashboard.hero.demoNotice')}</span>
      </div>
    </section>
  );
}

function HeroFigure({ figure }: { figure: Figure }) {
  const { t } = useI18n();
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  if (state === 'error' || !figure.assetUrl) return null;
  return (
    <figure className="hidden w-[168px] shrink-0 @5xl:block">
      <div className="overflow-hidden rounded-md border border-line bg-surface-2 p-1 shadow-sm">
        <div className="relative aspect-[5/2] overflow-hidden rounded-sm bg-[var(--paper-bg)]">
          <img
            src={figure.assetUrl}
            alt={t('dashboard.hero.thumbAlt', { name: figure.name })}
            loading="lazy"
            decoding="async"
            className={cn(
              'h-full w-full object-cover transition-opacity duration-200',
              state === 'ok' ? 'opacity-100' : 'opacity-0',
            )}
            onLoad={() => setState('ok')}
            onError={() => setState('error')}
          />
          {state === 'loading' ? (
            <div className="absolute inset-0 grid place-items-center">
              <ImageIcon className="h-4 w-4 text-faint" aria-hidden="true" />
            </div>
          ) : null}
          {state === 'ok' ? (
            <span className="absolute right-1 top-1 inline-flex h-[15px] items-center rounded-[3px] border border-line bg-surface/90 px-1 text-[8.5px] font-medium leading-none text-muted">
              {t('dashboard.hero.thumbDemo')}
            </span>
          ) : null}
        </div>
      </div>
      <figcaption className="mt-1.5 truncate text-[9.5px] text-faint">
        {t('dashboard.hero.figureLabel', { name: figure.name })}
      </figcaption>
    </figure>
  );
}
