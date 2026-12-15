import {
  ClipboardCheck,
  FlaskConical,
  Image as ImageIcon,
  Landmark,
  LayoutDashboard,
  Library,
  Settings,
  SquarePen,
  type LucideIcon,
} from 'lucide-react';
import type { ModuleId } from '@/types';

export interface ModuleMeta {
  id: ModuleId;
  icon: LucideIcon;
  labelKey: string;
  hintKey: string;
}

export const MODULE_ORDER: ModuleId[] = [
  'dashboard',
  'editor',
  'literature',
  'experiment',
  'figure',
  'venue',
  'review',
  'settings',
];

export const MODULE_META: Record<ModuleId, ModuleMeta> = {
  dashboard: { id: 'dashboard', icon: LayoutDashboard, labelKey: 'nav.dashboard', hintKey: 'nav.dashboardHint' },
  editor: { id: 'editor', icon: SquarePen, labelKey: 'nav.editor', hintKey: 'nav.editorHint' },
  literature: { id: 'literature', icon: Library, labelKey: 'nav.literature', hintKey: 'nav.literatureHint' },
  experiment: { id: 'experiment', icon: FlaskConical, labelKey: 'nav.experiment', hintKey: 'nav.experimentHint' },
  figure: { id: 'figure', icon: ImageIcon, labelKey: 'nav.figure', hintKey: 'nav.figureHint' },
  venue: { id: 'venue', icon: Landmark, labelKey: 'nav.venue', hintKey: 'nav.venueHint' },
  review: { id: 'review', icon: ClipboardCheck, labelKey: 'nav.review', hintKey: 'nav.reviewHint' },
  settings: { id: 'settings', icon: Settings, labelKey: 'nav.settings', hintKey: 'nav.settingsHint' },
};

export const PRIMARY_MODULES: ModuleId[] = MODULE_ORDER.filter((id) => id !== 'settings');

/**
 * Modules whose left sidebar adds unique navigation/content. Other modules are
 * self-contained (their workspace already shows the same projects, lists or
 * settings), so the shell hides the outer sidebar there to avoid duplicate UI.
 */
export const SIDEBAR_MODULES: ModuleId[] = ['editor', 'literature'];

export function moduleHasSidebar(moduleId: ModuleId): boolean {
  return SIDEBAR_MODULES.includes(moduleId);
}
