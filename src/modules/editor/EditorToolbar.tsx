import { useEffect, useRef } from 'react';
import {
  Code2,
  Columns2,
  Crosshair,
  Eye,
  Languages,
  LayoutPanelTop,
  Maximize2,
  Move,
  Play,
  Save,
  Search,
  Sigma,
  Sparkles,
  Table2,
} from 'lucide-react';
import { Button, Kbd, Segmented } from '@/components/ui';
import type { EditorUiState } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useI18n } from '@/i18n';
import { compactCombo, tooltipCombo } from './editorUtils';

type EditorMode = EditorUiState['mode'];

interface EditorToolbarProps {
  mode: EditorMode;
  onModeChange: (mode: EditorMode) => void;
  hasFileTab: boolean;
  hasTable: boolean;
  findOpen: boolean;
  tableActive: boolean;
  layoutActive: boolean;
  compiling: boolean;
  onSave: () => void;
  onFind: () => void;
  onFormula: () => void;
  onOpenTable: () => void;
  onOpenLayout: () => void;
  onCompile: () => void;
  onSyncForward: () => void;
  syncAvailable: boolean;
  /** V0.3 layout edit mode */
  interactionMode: 'browse' | 'sync' | 'layout';
  layoutEditAvailable: boolean;
  layoutEditTitle: string;
  onToggleLayoutEdit: () => void;
  /** V0.4 AI writing drawer */
  aiWritingOpen: boolean;
  aiWritingAvailable: boolean;
  onToggleAiWriting: () => void;
  /** V0.6.1 Chinese live translation surface (inverted floating card). */
  liveTranslationEnabled: boolean;
  liveTranslationAvailable: boolean;
  onToggleLiveTranslation: () => void;
}

const MODE_TEST_IDS = ['editor-mode-source', 'editor-mode-visual', 'editor-mode-split'];

/**
 * Compact editor toolbar: mode switch, save/find/formula tools,
 * Smart Table & Layout Studio shortcuts and the primary demo Compile button.
 * Shortcut hints come from app settings and are only shown while enabled.
 */
export function EditorToolbar({
  mode,
  onModeChange,
  hasFileTab,
  hasTable,
  findOpen,
  tableActive,
  layoutActive,
  compiling,
  onSave,
  onFind,
  onFormula,
  onOpenTable,
  onOpenLayout,
  onCompile,
  onSyncForward,
  syncAvailable,
  interactionMode,
  layoutEditAvailable,
  layoutEditTitle,
  onToggleLayoutEdit,
  aiWritingOpen,
  aiWritingAvailable,
  onToggleAiWriting,
  liveTranslationEnabled,
  liveTranslationAvailable,
  onToggleLiveTranslation,
}: EditorToolbarProps) {
  const { t } = useI18n();
  const shortcutsEnabled = useAppStore((state) => state.settings.shortcutsEnabled);
  const shortcuts = useAppStore((state) => state.settings.shortcuts);
  const compileStale = useEditorStore((state) => state.compile.stale);
  const layoutEditing = interactionMode === 'layout';
  const syncBlocked = layoutEditing || compileStale || !syncAvailable;
  const syncTitle = layoutEditing
    ? t('visual.sync.blockedLayout')
    : compileStale
      ? t('visual.sync.stale')
      : syncAvailable
        ? t('latex.toolbar.synctexTitle')
        : t('latex.toolbar.synctexDisabled');
  const modeRef = useRef<HTMLDivElement>(null);

  /* Attach stable testids to the Segmented buttons (primitive has no per-option testid). */
  useEffect(() => {
    const root = modeRef.current;
    if (!root) return;
    const buttons = Array.from(root.querySelectorAll('button'));
    buttons.forEach((button, index) => {
      const testId = MODE_TEST_IDS[index];
      if (testId) button.setAttribute('data-testid', testId);
    });
  }, []);

  const findCombo = shortcutsEnabled ? shortcuts.find : undefined;
  const formulaCombo = shortcutsEnabled ? shortcuts.formula : undefined;
  const compileCombo = shortcutsEnabled ? shortcuts.compile : undefined;
  const saveCombo = shortcutsEnabled ? shortcuts.save : undefined;

  const withHint = (base: string, combo?: string): string => {
    const pretty = tooltipCombo(combo);
    return pretty ? base + ' · ' + pretty : base;
  };

  return (
    <div
      role="toolbar"
      aria-label={t('editor.toolbar.aria')}
      data-testid="editor-toolbar"
      className="ed-toolbar flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel-2 px-2.5 py-1.5"
    >
      <div ref={modeRef} className="ed-toolbar-mode shrink-0" title={hasFileTab ? undefined : t('editor.toolbar.modeDisabled')}>
        <Segmented<EditorMode>
          size="xs"
          value={mode}
          onChange={(next) => onModeChange(next)}
          ariaLabel={t('editor.toolbar.modeAria')}
          options={[
            {
              value: 'source',
              label: t('editor.toolbar.source'),
              icon: Code2,
              title: t('editor.toolbar.modeSourceTitle'),
              disabled: !hasFileTab,
            },
            {
              value: 'visual',
              label: t('editor.toolbar.visual'),
              icon: Eye,
              title: t('editor.toolbar.modeVisualTitle'),
              disabled: !hasFileTab,
            },
            {
              value: 'split',
              label: t('editor.toolbar.split'),
              icon: Columns2,
              title: t('editor.toolbar.modeSplitTitle'),
              disabled: !hasFileTab,
            },
          ]}
        />
      </div>

      <span className="ed-toolbar-sep" aria-hidden="true" />

      <Button
        size="xs"
        variant="ghost"
        icon={Save}
        onClick={onSave}
        title={withHint(t('editor.toolbar.saveTitle'), saveCombo)}
        data-testid="editor-save"
      >
        <span className="ed-tb-label">{t('editor.toolbar.save')}</span>
      </Button>

      <Button
        size="xs"
        variant="ghost"
        icon={Search}
        active={findOpen}
        aria-pressed={findOpen}
        onClick={onFind}
        title={withHint(t('editor.toolbar.findTitle'), findCombo)}
        data-testid="editor-find"
      >
        <span className="ed-tb-label">{t('editor.toolbar.find')}</span>
        {findCombo ? <Kbd className="ed-tb-kbd ed-kbd-hint">{compactCombo(findCombo)}</Kbd> : null}
      </Button>

      <Button
        size="xs"
        variant="ghost"
        icon={Sigma}
        onClick={onFormula}
        title={withHint(t('editor.toolbar.formulaTitle'), formulaCombo)}
        data-testid="editor-formula"
      >
        <span className="ed-tb-label">{t('editor.toolbar.formula')}</span>
        {formulaCombo ? <Kbd className="ed-tb-kbd ed-kbd-hint">{compactCombo(formulaCombo)}</Kbd> : null}
      </Button>

      <Button
        size="xs"
        variant={aiWritingOpen ? 'subtle' : 'secondary'}
        icon={Sparkles}
        active={aiWritingOpen}
        aria-pressed={aiWritingOpen}
        className="ed-ai-writing-btn"
        disabled={!aiWritingAvailable && !aiWritingOpen}
        onClick={onToggleAiWriting}
        title={aiWritingAvailable || aiWritingOpen ? t('editor.aiWriting.toolbarTitle') : t('editor.aiWriting.toolbarUnavailable')}
        data-testid="editor-ai-writing"
      >
        <span className="ed-ai-writing-label">{t('editor.aiWriting.toolbar')}</span>
      </Button>

      <Button
        size="xs"
        variant={liveTranslationEnabled ? 'subtle' : 'secondary'}
        icon={Languages}
        active={liveTranslationEnabled}
        aria-pressed={liveTranslationEnabled}
        className="ed-live-translation-btn"
        disabled={!liveTranslationAvailable && !liveTranslationEnabled}
        onClick={onToggleLiveTranslation}
        title={
          liveTranslationAvailable || liveTranslationEnabled
            ? t('editor.liveTranslation.toolbarTitle')
            : t('editor.liveTranslation.toolbarUnavailable')
        }
        data-testid="editor-live-translation"
      >
        <span className="ed-ai-writing-label">{t('editor.liveTranslation.toolbar')}</span>
      </Button>

      <Button
        size="xs"
        variant={layoutEditing ? 'subtle' : 'secondary'}
        icon={Move}
        active={layoutEditing}
        aria-pressed={layoutEditing}
        className="ed-layout-edit-btn"
        disabled={!layoutEditAvailable && !layoutEditing}
        onClick={onToggleLayoutEdit}
        title={layoutEditTitle}
        data-testid="editor-layout-edit"
      >
        <span className="ed-layout-edit-label">
          {layoutEditing ? t('visual.toolbar.layoutEditActive') : t('visual.toolbar.layoutEdit')}
        </span>
      </Button>

      <div className="ed-toolbar-right">
        <Button
          size="xs"
          variant="ghost"
          icon={Crosshair}
          onClick={onSyncForward}
          disabled={syncBlocked || !hasFileTab}
          title={syncTitle}
          data-testid="editor-synctex-forward"
        >
          <span className="ed-tb-label">{t('latex.toolbar.synctex')}</span>
        </Button>

        <Button
          size="xs"
          variant={tableActive ? 'subtle' : 'secondary'}
          icon={Table2}
          active={tableActive}
          disabled={!hasTable}
          onClick={onOpenTable}
          title={hasTable ? t('editor.toolbar.tableTitle') : t('editor.toolbar.tableUnavailable')}
          data-testid="editor-table"
        >
          <span className="ed-tb-label">{t('editor.toolbar.table')}</span>
        </Button>

        <Button
          size="xs"
          variant={layoutActive ? 'subtle' : 'secondary'}
          icon={LayoutPanelTop}
          active={layoutActive}
          onClick={onOpenLayout}
          title={t('editor.toolbar.layoutTitle')}
          data-testid="editor-layout"
        >
          <span className="ed-tb-label">{t('editor.toolbar.layout')}</span>
        </Button>

        <Button
          size="xs"
          variant="primary"
          className="ed-compile-btn"
          icon={Play}
          loading={compiling}
          disabled={compiling}
          onClick={onCompile}
          title={withHint(t('editor.toolbar.compileTitle'), compileCombo)}
          data-testid="compile-button"
        >
          <span>{compiling ? t('editor.toolbar.compiling') : t('editor.toolbar.compile')}</span>
          {compileCombo ? <Kbd className="ed-tb-kbd ed-kbd-hint">{compactCombo(compileCombo)}</Kbd> : null}
        </Button>
      </div>
    </div>
  );
}
