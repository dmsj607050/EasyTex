import { useEffect, useState } from 'react';
import { CircleAlert, Info, Keyboard, PencilLine, RotateCcw, X } from 'lucide-react';
import type { ShortcutAction } from '@/types';
import { useI18n } from '@/i18n';
import { Badge, Button, Kbd } from '@/components/ui';
import { cn } from '@/lib/cn';
import { eventToCombo } from '@/lib/shortcuts';
import { DEFAULT_SHORTCUTS, useAppStore } from '@/store/useAppStore';
import { toastSuccess, toastWarning } from '@/store/useToastStore';
import { SettingsCard, SettingsSection, SettingsSwitch } from './SettingsParts';
import { SHORTCUT_ACTIONS, comboParts } from './settingsUtils';

interface ShortcutError {
  action: ShortcutAction;
  message: string;
}

export function ShortcutsSection() {
  const { t } = useI18n();
  const settings = useAppStore((state) => state.settings);
  const updateSettings = useAppStore((state) => state.updateSettings);
  const shortcuts = settings.shortcuts;

  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState<ShortcutError | null>(null);

  const cancelRecording = () => {
    setRecording(null);
    setError(null);
  };

  const startRecording = (action: ShortcutAction) => {
    setError(null);
    setRecording(action);
  };

  useEffect(() => {
    if (!recording) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setRecording(null);
        setError(null);
        return;
      }
      if (event.key === 'Tab') {
        /* Let focus move away and stop recording gracefully. */
        setRecording(null);
        setError(null);
        return;
      }
      if (
        event.key === 'Control' ||
        event.key === 'Meta' ||
        event.key === 'Alt' ||
        event.key === 'Shift'
      ) {
        return;
      }
      if (!event.key || event.key === 'Unidentified' || event.key === 'Dead') return;

      event.preventDefault();
      event.stopPropagation();

      const combo = eventToCombo(event);
      const hasPrimaryModifier = event.ctrlKey || event.altKey || event.metaKey;

      if (!hasPrimaryModifier) {
        const message = t('settings.shortcuts.errorModifier');
        setError({ action: recording, message });
        toastWarning(message);
        return;
      }

      const duplicate = SHORTCUT_ACTIONS.find(
        (action) =>
          action !== recording && shortcuts[action].toLowerCase() === combo.toLowerCase(),
      );
      if (duplicate) {
        const message = t('settings.shortcuts.errorDuplicate', {
          action: t('shortcuts.' + duplicate),
          combo,
        });
        setError({ action: recording, message });
        toastWarning(message);
        return;
      }

      const actionLabel = t('shortcuts.' + recording);
      updateSettings({ shortcuts: { ...shortcuts, [recording]: combo } });
      toastSuccess(
        t('settings.shortcuts.updated'),
        t('settings.shortcuts.updatedDesc', { action: actionLabel, combo }),
      );
      setError(null);
      setRecording(null);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recording, shortcuts, t, updateSettings]);

  const handleReset = () => {
    updateSettings({ shortcuts: { ...DEFAULT_SHORTCUTS } });
    setRecording(null);
    setError(null);
    toastSuccess(t('settings.shortcuts.resetToast'), t('settings.shortcuts.resetToastDesc'));
  };

  return (
    <SettingsSection
      id="shortcuts"
      icon={Keyboard}
      title={t('settings.nav.shortcuts')}
      description={t('settings.shortcuts.desc')}
    >
      <SettingsCard>
        <SettingsSwitch
          testId="settings-shortcuts-enabled"
          checked={settings.shortcutsEnabled}
          onChange={(checked) => updateSettings({ shortcutsEnabled: checked })}
          label={t('settings.shortcuts.enabledLabel')}
          description={t('settings.shortcuts.enabledDesc')}
        />
        {!settings.shortcutsEnabled ? (
          <p className="flex items-start gap-1.5 px-4 py-2.5 text-[10.5px] leading-relaxed text-warn">
            <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
            {t('settings.shortcuts.disabledHint')}
          </p>
        ) : null}
      </SettingsCard>

      <div className="panel-card overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-2.5 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1 basis-[260px]">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[12.5px] font-medium text-ink">
                {t('settings.shortcuts.keyboardAria')}
              </h3>
              <Badge variant="neutral" size="xs">
                {SHORTCUT_ACTIONS.length}
              </Badge>
            </div>
            <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted">
              {t('settings.shortcuts.note')}
            </p>
          </div>
          <span data-testid="settings-shortcut-reset" className="inline-flex">
            <Button
              data-testid="shortcut-reset"
              size="sm"
              variant="secondary"
              icon={RotateCcw}
              onClick={handleReset}
            >
              {t('settings.shortcuts.reset')}
            </Button>
          </span>
        </div>

        <p className="sr-only" aria-live="polite">
          {recording
            ? t('settings.shortcuts.recordingStatus', {
                action: t('shortcuts.' + recording),
                hint: t('settings.shortcuts.recordingHint'),
              })
            : ''}
        </p>

        <ul aria-label={t('settings.shortcuts.keyboardAria')} className="divide-y divide-line">
          {SHORTCUT_ACTIONS.map((action) => {
            const actionLabel = t('shortcuts.' + action);
            const combo = shortcuts[action];
            const isRecording = recording === action;
            const rowError = error && error.action === action ? error.message : null;
            const errorId = 'shortcut-error-' + action;
            return (
              <li
                key={action}
                data-testid={'shortcut-row-' + action}
                className={cn(
                  'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 transition-colors',
                  isRecording && 'bg-accent-softer',
                )}
              >
                <div className="min-w-0 flex-1 basis-[200px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12.5px] font-medium text-ink">{actionLabel}</span>
                    {rowError ? (
                      <Badge variant="danger" size="xs" dot>
                        {t('settings.shortcuts.errorBadge')}
                      </Badge>
                    ) : null}
                  </div>
                  {isRecording ? (
                    <p className="mt-1 flex items-start gap-1.5 text-[10.5px] leading-snug text-accent">
                      <span
                        className="mt-[5px] h-1.5 w-1.5 shrink-0 animate-pulse-soft rounded-full bg-accent"
                        aria-hidden="true"
                      />
                      {t('settings.shortcuts.recordingHint')}
                    </p>
                  ) : null}
                  {rowError ? (
                    <p
                      id={errorId}
                      role="alert"
                      data-testid={'shortcut-error-' + action}
                      className="mt-1 flex items-start gap-1 text-[10.5px] leading-snug text-danger"
                    >
                      <CircleAlert className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
                      {rowError}
                    </p>
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {isRecording ? (
                    <span
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent-line bg-accent-soft px-2.5 text-[11px] font-medium text-accent"
                      aria-hidden="true"
                    >
                      <span className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-accent" />
                      {t('settings.shortcuts.recording')}
                    </span>
                  ) : (
                    <span
                      data-testid={'shortcut-combo-' + action}
                      aria-label={combo}
                      className="inline-flex h-7 items-center gap-1"
                    >
                      {comboParts(combo).map((part, index) => (
                        <span key={index} className="inline-flex items-center gap-1">
                          {index > 0 ? (
                            <span className="text-[10px] text-faint" aria-hidden="true">
                              +
                            </span>
                          ) : null}
                          <Kbd>{part}</Kbd>
                        </span>
                      ))}
                    </span>
                  )}
                  <span data-testid={'shortcut-record-' + action} className="inline-flex">
                    <Button
                      data-testid={'settings-shortcut-record-' + action}
                      size="xs"
                      variant={isRecording ? 'subtle' : 'secondary'}
                      icon={isRecording ? X : PencilLine}
                      aria-label={
                        isRecording
                          ? t('settings.shortcuts.cancelAria', { action: actionLabel })
                          : t('settings.shortcuts.recordAria', { action: actionLabel })
                      }
                      aria-pressed={isRecording}
                      aria-describedby={!isRecording && rowError ? errorId : undefined}
                      title={
                        isRecording
                          ? t('settings.shortcuts.escCancel')
                          : t('settings.shortcuts.recordButton')
                      }
                      onClick={() =>
                        isRecording ? cancelRecording() : startRecording(action)
                      }
                    >
                      {isRecording ? t('settings.shortcuts.cancel') : t('settings.shortcuts.record')}
                    </Button>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </SettingsSection>
  );
}
