import { PanelLeftClose } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { MODULE_META } from '@/config/modules';
import { useI18n } from '@/i18n';
import { IconButton } from '@/components/ui';
import { cn } from '@/lib/cn';
import { ModuleSidebarContent } from './ModuleSidebars';

export function Sidebar() {
  const activeModule = useAppStore((s) => s.activeModule);
  const width = useAppStore((s) => s.layout.sidebarWidth);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const { t } = useI18n();
  const meta = MODULE_META[activeModule];
  const Icon = meta.icon;

  return (
    <aside
      data-testid="sidebar"
      aria-label={t(meta.labelKey)}
      style={{ width }}
      className="relative flex h-full min-h-0 shrink-0 flex-col border-r border-line bg-[var(--sidebar)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line/80 pl-3 pr-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <Icon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">{t(meta.labelKey)}</span>
          <span className="truncate text-[10px] text-faint">· {t('sidebar.workspace')}</span>
        </div>
        <IconButton
          label={t('sidebar.collapse')}
          icon={PanelLeftClose}
          size="sm"
          onClick={() => toggleSidebar(true)}
          data-testid="sidebar-collapse"
        />
      </div>
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <ModuleSidebarContent module={activeModule} />
      </div>
    </aside>
  );
}
