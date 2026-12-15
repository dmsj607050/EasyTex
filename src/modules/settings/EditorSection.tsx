import { Code2, FileCode2 } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/useAppStore';
import { OptionPills, SettingRow, SettingsCard, SettingsSection, SettingsSwitch } from './SettingsParts';
import {
  EDITOR_FONTS,
  EDITOR_PREVIEW_ACTIVE_LINE,
  EDITOR_PREVIEW_LINES,
  resolveFontId,
  resolveFontStack,
} from './settingsUtils';

export function EditorSection() {
  const { t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const editor = settings.editor;

  const fontId = resolveFontId(editor.fontFamily);
  const fontStack = resolveFontStack(editor.fontFamily);

  const previewLineStyle = {
    fontFamily: fontStack,
    fontSize: editor.fontSize + 'px',
    lineHeight: 1.72,
  };

  return (
    <SettingsSection
      id="editor"
      icon={FileCode2}
      title={t('settings.nav.editor')}
      description={t('settings.editor.desc')}
    >
      <SettingsCard>
        <SettingRow
          label={t('settings.editor.fontSize')}
          description={t('settings.editor.fontSizeDesc')}
          htmlFor="setting-editor-font-size"
        >
          <input
            id="setting-editor-font-size"
            data-testid="settings-editor-font-size"
            type="range"
            min={12}
            max={16}
            step={1}
            value={editor.fontSize}
            onChange={(event) =>
              updateSettings({ editor: { fontSize: Number(event.target.value) } })
            }
            className="st-range h-1.5 w-[150px] cursor-pointer"
            aria-valuetext={t('settings.editor.fontSizeValue', { value: editor.fontSize })}
          />
          <span className="mono w-[46px] text-right text-[11.5px] font-medium tabular-nums text-ink-2">
            {t('settings.editor.fontSizeValue', { value: editor.fontSize })}
          </span>
        </SettingRow>

        <SettingRow
          label={t('settings.editor.fontFamily')}
          description={t('settings.editor.fontFamilyDesc')}
          htmlFor="setting-editor-font-family"
        >
          <select
            id="setting-editor-font-family"
            data-testid="settings-editor-font-family"
            className="select-base w-[200px] max-w-full"
            value={fontId}
            onChange={(event) => {
              const next = EDITOR_FONTS.find((font) => font.id === event.target.value);
              if (next) updateSettings({ editor: { fontFamily: next.stack } });
            }}
          >
            {EDITOR_FONTS.map((font) => (
              <option key={font.id} value={font.id}>
                {t(font.labelKey)}
              </option>
            ))}
          </select>
        </SettingRow>

        <SettingRow
          label={t('settings.editor.tabSize')}
          description={t('settings.editor.tabSizeDesc')}
        >
          <OptionPills
            ariaLabel={t('settings.editor.tabSize')}
            testId="settings-editor-tab-size"
            value={String(editor.tabSize) as '2' | '4'}
            onChange={(value) => updateSettings({ editor: { tabSize: Number(value) } })}
            options={[
              { value: '2', label: '2', testId: 'settings-editor-tab-size-2' },
              { value: '4', label: '4', testId: 'settings-editor-tab-size-4' },
            ]}
          />
          <span className="text-[10.5px] text-faint">{t('settings.editor.spaces')}</span>
        </SettingRow>
      </SettingsCard>

      <SettingsCard>
        <SettingsSwitch
          testId="settings-editor-word-wrap"
          checked={editor.wordWrap}
          onChange={(checked) => updateSettings({ editor: { wordWrap: checked } })}
          label={t('settings.editor.wordWrap')}
          description={t('settings.editor.wordWrapDesc')}
        />
        <SettingsSwitch
          testId="settings-editor-line-numbers"
          checked={editor.lineNumbers}
          onChange={(checked) => updateSettings({ editor: { lineNumbers: checked } })}
          label={t('settings.editor.lineNumbers')}
          description={t('settings.editor.lineNumbersDesc')}
        />
        <SettingsSwitch
          testId="settings-editor-minimap"
          checked={editor.minimap}
          onChange={(checked) => updateSettings({ editor: { minimap: checked } })}
          label={t('settings.editor.minimap')}
          description={t('settings.editor.minimapDesc')}
        />
        <SettingsSwitch
          testId="settings-editor-highlight-active-line"
          checked={editor.highlightActiveLine}
          onChange={(checked) => updateSettings({ editor: { highlightActiveLine: checked } })}
          label={t('settings.editor.highlightActiveLine')}
          description={t('settings.editor.highlightActiveLineDesc')}
        />
        <SettingsSwitch
          testId="settings-editor-auto-save"
          checked={editor.autoSave}
          onChange={(checked) => updateSettings({ editor: { autoSave: checked } })}
          label={t('settings.editor.autoSave')}
          description={t('settings.editor.autoSaveDesc')}
        />
        <SettingRow
          label={t('settings.editor.autoSaveDelay')}
          description={t('settings.editor.autoSaveDelayDesc')}
          htmlFor="setting-editor-autosave-delay"
        >
          <input
            id="setting-editor-autosave-delay"
            data-testid="settings-editor-auto-save-delay"
            type="range"
            min={200}
            max={2000}
            step={100}
            value={editor.autoSaveDelay}
            onChange={(event) =>
              updateSettings({ editor: { autoSaveDelay: Number(event.target.value) } })
            }
            className="st-range h-1.5 w-[150px] cursor-pointer"
            aria-valuetext={t('settings.editor.autoSaveDelayValue', { value: editor.autoSaveDelay })}
          />
          <span className="mono w-[58px] text-right text-[11.5px] font-medium tabular-nums text-ink-2">
            {t('settings.editor.autoSaveDelayValue', { value: editor.autoSaveDelay })}
          </span>
        </SettingRow>
      </SettingsCard>

      {/* Live preview */}
      <div
        data-testid="settings-editor-preview"
        role="group"
        aria-label={t('settings.editor.previewAria')}
        data-preview-font-size={editor.fontSize}
        data-preview-font-id={fontId}
        data-preview-tab-size={editor.tabSize}
        className="panel-card overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Code2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <h3 className="text-[12px] font-semibold text-ink">{t('settings.editor.previewTitle')}</h3>
            <Badge variant="neutral" size="xs">
              {t('settings.editor.previewBadge')}
            </Badge>
          </div>
          <span className="text-[10px] text-faint">{t('settings.editor.previewHint')}</span>
        </div>

        <div className="flex min-w-0 bg-[var(--panel)]">
          <div className="min-w-0 flex-1 overflow-x-auto">
            <pre
              className="m-0 min-w-0 py-3 font-mono"
              style={{
                ...previewLineStyle,
                tabSize: editor.tabSize,
              }}
              aria-hidden="true"
            >
              {EDITOR_PREVIEW_LINES.map((line, index) => {
                const isActive = editor.highlightActiveLine && index === EDITOR_PREVIEW_ACTIVE_LINE;
                return (
                  <div
                    key={index}
                    className={cn(
                      'flex min-w-0 px-3',
                      isActive && 'bg-accent-softer shadow-[inset_2px_0_0_var(--accent)]',
                    )}
                  >
                    {editor.lineNumbers ? (
                      <span
                        className="mr-3 inline-block w-5 shrink-0 select-none text-right text-[var(--faint)]"
                        style={{ fontSize: Math.max(10, editor.fontSize - 2) }}
                      >
                        {index + 1}
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        'min-w-0',
                        isActive ? 'text-[var(--ink)]' : 'text-[var(--ink-2)]',
                      )}
                      style={{
                        whiteSpace: editor.wordWrap ? 'pre-wrap' : 'pre',
                        overflowWrap: editor.wordWrap ? 'anywhere' : 'normal',
                        wordBreak: editor.wordWrap ? 'break-word' : 'normal',
                      }}
                    >
                      {' '.repeat(line.indent * editor.tabSize) + line.text}
                    </span>
                  </div>
                );
              })}
            </pre>
          </div>

          {editor.minimap ? (
            <div
              aria-hidden="true"
              className="hidden w-[54px] shrink-0 flex-col gap-[3px] border-l border-line bg-[var(--panel-2)] p-2.5 sm:flex"
            >
              {EDITOR_PREVIEW_LINES.map((line, index) => {
                const isActive = editor.highlightActiveLine && index === EDITOR_PREVIEW_ACTIVE_LINE;
                return (
                  <span
                    key={index}
                    className={cn(
                      'block h-[3px] rounded-full',
                      isActive ? 'bg-accent/80' : 'bg-line-strong',
                    )}
                    style={{
                      marginLeft: line.indent * 5,
                      width: Math.max(
                        8,
                        Math.min(34 - line.indent * 5, line.text.length * 1.5),
                      ),
                    }}
                  />
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-3.5 py-2 text-[10px] text-faint">
          <span className="mono text-ink-2">{t('settings.editor.fontSizeValue', { value: editor.fontSize })}</span>
          <span aria-hidden="true">·</span>
          <span>{t('settings.editor.previewTab', { size: editor.tabSize })}</span>
          <span aria-hidden="true">·</span>
          <span>{editor.wordWrap ? t('settings.editor.previewWrapOn') : t('settings.editor.previewWrapOff')}</span>
          {editor.lineNumbers ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t('settings.editor.previewLineNumbers')}</span>
            </>
          ) : null}
          {editor.minimap ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t('settings.editor.previewMinimap')}</span>
            </>
          ) : null}
          {editor.highlightActiveLine ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t('settings.editor.previewActiveLine')}</span>
            </>
          ) : null}
          <span className="ml-auto">{t('settings.editor.previewCaption')}</span>
        </div>
      </div>
    </SettingsSection>
  );
}
