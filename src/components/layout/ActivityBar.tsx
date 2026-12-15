import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { MODULE_META, MODULE_ORDER, PRIMARY_MODULES, moduleHasSidebar } from '@/config/modules';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';

export function ActivityBar() {
  const activeModule = useAppStore((s) => s.activeModule);
  const setActiveModule = useAppStore((s) => s.setActiveModule);
  const sidebarCollapsed = useAppStore((s) => s.layout.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const { t } = useI18n();
  const supportsSidebar = moduleHasSidebar(activeModule);

  const renderItem = (id: (typeof MODULE_ORDER)[number]) => {
    const meta = MODULE_META[id];
    const Icon = meta.icon;
    const active = activeModule === id;
    return (
      <button
        key={id}
        type="button"
        aria-label={t(meta.labelKey)}
        aria-current={active ? 'page' : undefined}
        title={t(meta.labelKey)}
        data-testid={'activity-' + id}
        onClick={() => setActiveModule(id)}
        className={cn(
          'group relative flex h-10 w-12 items-center justify-center outline-none transition-colors duration-100',
          'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
          active ? 'text-accent' : 'text-muted hover:text-ink',
        )}
      >
        {active ? (
          <span className="absolute left-0 top-2 bottom-2 w-[2px] rounded-r-full bg-accent" aria-hidden="true" />
        ) : null}
        <span
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-100',
            active ? 'bg-accent-soft' : 'group-hover:bg-surface-2',
          )}
        >
          <Icon className="h-[17px] w-[17px]" strokeWidth={active ? 2.1 : 1.8} aria-hidden="true" />
        </span>
        <span
          role="tooltip"
          className="pointer-events-none absolute left-[calc(100%+8px)] top-1/2 z-[80] -translate-y-1/2 whitespace-nowrap rounded-md border border-line-strong bg-panel px-2.5 py-1.5 text-[11.5px] font-medium text-ink opacity-0 shadow-[var(--shadow-md)] transition-opacity delay-200 duration-100 group-hover:opacity-100"
        >
          {t(meta.labelKey)}
        </span>
      </button>
    );
  };

  return (
    <nav
      aria-label={t('sidebar.workspace')}
      data-testid="activity-bar"
      className="relative z-40 flex h-full w-12 shrink-0 flex-col items-center border-r border-line bg-[var(--activitybar)] py-1.5"
    >
      <div className="flex flex-1 flex-col items-center gap-0.5">{PRIMARY_MODULES.map(renderItem)}</div>
      <div className="my-1.5 h-px w-6 bg-line" aria-hidden="true" />
      {renderItem('settings')}
      <div className="my-1 h-px w-6 bg-line" aria-hidden="true" />
      {supportsSidebar ? (
        <button
          type="button"
          onClick={() => toggleSidebar()}
          aria-label={sidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
          aria-pressed={!sidebarCollapsed}
          title={sidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
          data-testid="activity-sidebar-toggle"
          className="flex h-8 w-8 items-center justify-center rounded-md text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="h-[16px] w-[16px]" aria-hidden="true" />
          ) : (
            <PanelLeftClose className="h-[16px] w-[16px]" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </nav>
  );
}
