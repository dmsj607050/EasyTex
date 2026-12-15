import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  FileCode2,
  HardDrive,
  Info,
  Keyboard,
  Palette,
  Settings,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { useI18n } from '@/i18n';
import { Badge, PageHeader } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/useAppStore';
import { AiSection } from './AiSection';
import { AppearanceSection } from './AppearanceSection';
import { EditorSection } from './EditorSection';
import { LatexSection } from './LatexSection';
import { LiteratureSection } from './LiteratureSection';
import { SavedIndicator } from './SettingsParts';
import { ShortcutsSection } from './ShortcutsSection';
import { StorageSection } from './StorageSection';
import './settings.css';

type SectionId = 'appearance' | 'editor' | 'latex' | 'ai' | 'literature' | 'shortcuts' | 'storage';

interface SectionMeta {
  id: SectionId;
  icon: LucideIcon;
  labelKey: string;
}

const SECTIONS: SectionMeta[] = [
  { id: 'appearance', icon: Palette, labelKey: 'settings.nav.appearance' },
  { id: 'editor', icon: FileCode2, labelKey: 'settings.nav.editor' },
  { id: 'latex', icon: Terminal, labelKey: 'settings.nav.latex' },
  { id: 'ai', icon: Sparkles, labelKey: 'settings.nav.ai' },
  { id: 'literature', icon: BookOpen, labelKey: 'settings.nav.literature' },
  { id: 'shortcuts', icon: Keyboard, labelKey: 'settings.nav.shortcuts' },
  { id: 'storage', icon: HardDrive, labelKey: 'settings.nav.storage' },
];

export default function SettingsWorkspace() {
  const { t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const reduceMotion = settings.reduceMotion;

  const rootRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SectionId>('appearance');

  /* Subtle "saved locally" indicator: settings persist immediately through
     the store's LocalStorage middleware; flash the indicator on each change. */
  const [justSaved, setJustSaved] = useState(false);
  const previousSettings = useRef(settings);
  const savedTimer = useRef<number | null>(null);

  useEffect(() => {
    if (previousSettings.current === settings) return;
    previousSettings.current = settings;
    setJustSaved(true);
    if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => {
      savedTimer.current = null;
      setJustSaved(false);
    }, 1800);
  }, [settings]);

  useEffect(() => {
    return () => {
      if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
    };
  }, []);

  /* Scroll spy for the sticky section navigation. */
  const updateActive = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const rootTop = root.getBoundingClientRect().top;
    const wide = layoutRef.current ? layoutRef.current.clientWidth >= 720 : true;
    const threshold = wide ? 140 : 150;
    let current: SectionId = 'appearance';
    for (const section of SECTIONS) {
      const el = document.getElementById('settings-section-' + section.id);
      if (!el) continue;
      if (el.getBoundingClientRect().top - rootTop <= threshold) current = section.id;
    }
    if (root.scrollTop + root.clientHeight >= root.scrollHeight - 8) current = 'storage';
    setActive(current);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        updateActive();
      });
    };
    root.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && layoutRef.current) {
      observer = new ResizeObserver(schedule);
      observer.observe(layoutRef.current);
    }
    updateActive();
    return () => {
      root.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (observer) observer.disconnect();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [updateActive]);

  const handleNavigate = (id: SectionId) => {
    setActive(id);
    const el = document.getElementById('settings-section-' + id);
    if (!el) return;
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  const idleLabel = t('settings.savedIdle');
  const savedLabel = t('settings.savedJust');

  return (
    <div
      ref={rootRef}
      data-testid="settings-workspace"
      className="h-full min-h-0 overflow-y-auto bg-canvas text-ink"
    >
      <div className="st-page mx-auto w-full max-w-[960px] px-5 py-5">
        <PageHeader
          eyebrow={t('settings.eyebrow')}
          icon={Settings}
          title={t('settings.title')}
          description={t('settings.subtitle')}
          meta={
            <>
              <Badge variant="warn" dot>
                {t('settings.demoBadge')}
              </Badge>
              <SavedIndicator
                testId="settings-saved-indicator"
                justSaved={justSaved}
                idleLabel={idleLabel}
                savedLabel={savedLabel}
              />
            </>
          }
        />

        <div ref={layoutRef} className="st-layout mt-4">
          <div className="st-nav-wrap">
            <nav aria-label={t('settings.nav.label')} className="st-nav">
              {SECTIONS.map((section) => {
                const Icon = section.icon;
                const isActive = active === section.id;
                return (
                  <button
                    key={section.id}
                    type="button"
                    data-testid={'settings-nav-' + section.id}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => handleNavigate(section.id)}
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-[12px] font-medium transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                      isActive
                        ? 'bg-accent-soft text-accent'
                        : 'text-muted hover:bg-surface-2 hover:text-ink',
                    )}
                  >
                    <Icon
                      className={cn('h-3.5 w-3.5 shrink-0', isActive ? 'text-accent' : 'text-faint')}
                      aria-hidden="true"
                    />
                    <span className="whitespace-nowrap">{t(section.labelKey)}</span>
                  </button>
                );
              })}
            </nav>

            <span className="st-nav-saved">
              <SavedIndicator
                justSaved={justSaved}
                idleLabel={savedLabel}
                savedLabel={savedLabel}
                live={false}
              />
            </span>

            <div className="st-nav-footer">
              <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-faint">
                {t('settings.footer.versionShort')}
              </p>
              <div className="mt-2">
                <SavedIndicator
                  justSaved={justSaved}
                  idleLabel={idleLabel}
                  savedLabel={savedLabel}
                  live={false}
                />
              </div>
            </div>
          </div>

          <div className="st-main space-y-7">
            <AppearanceSection />
            <EditorSection />
            <LatexSection />
            <AiSection />
            <LiteratureSection />
            <ShortcutsSection />
            <StorageSection />

            <footer className="border-t border-line pt-3.5">
              <p className="flex items-start gap-1.5 text-[10.5px] leading-relaxed text-faint">
                <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                <span>{t('settings.footer.demo')}</span>
              </p>
              <p className="mono mt-1.5 text-[10px] text-faint">{t('settings.footer.version')}</p>
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
