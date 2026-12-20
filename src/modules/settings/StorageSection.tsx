import { useCallback, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileDown,
  HardDrive,
  Info,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { translate, useI18n } from '@/i18n';
import { Badge, Button, Modal, ProgressBar } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { useAiStore } from '@/store/useAiStore';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { resetProjectFilesForDemo } from '@/lib/projectFiles';
import {
  Callout,
  OptionPills,
  SettingRow,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from './SettingsParts';
import {
  backupFileName,
  buildBackupPayload,
  downloadTextFile,
  estimateStorageUsage,
  formatBytes,
} from './settingsUtils';

type StorageLocation = 'local' | 'indexeddb' | 'custom';
type BackupInterval = 'daily' | 'weekly' | 'manual';

export function StorageSection() {
  const { locale, t } = useI18n();
  const appState = useAppStore((state) => state);
  const projectState = useProjectStore((state) => state);
  const aiState = useAiStore((state) => state);
  const { settings, updateSettings, resetSettings, resetAppState } = appState;
  const { resetDemo, importBackup } = projectState;
  const importInputRef = useRef<HTMLInputElement>(null);

  const [resetOpen, setResetOpen] = useState(false);
  const openReset = useCallback(() => setResetOpen(true), []);
  const closeReset = useCallback(() => setResetOpen(false), []);

  const storage = settings.storage;

  /* Re-estimate whenever state that affects LocalStorage changes. */
  const usage = useMemo(() => estimateStorageUsage(), [appState, projectState, aiState]);

  const lastBackupText = storage.lastBackupAt
    ? formatDateTime(storage.lastBackupAt, locale)
    : t('settings.storage.neverBackedUp');
  const exportFile = backupFileName();

  const handleExport = () => {
    try {
      const file = backupFileName();
      const payload = buildBackupPayload();
      downloadTextFile(file, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
      toastSuccess(t('settings.storage.exportToast'), t('settings.storage.exportToastDesc', { file }));
    } catch (error) {
      toastError(locale === 'zh' ? '无法导出备份' : 'Backup export failed', error instanceof Error ? error.message : String(error));
    }
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || (parsed as { kind?: unknown }).kind !== 'eastex-project-backup') throw new Error('不是 EasyTex 备份文件');
      const payload = parsed as Record<string, unknown>;
      const projectPayload = Object.fromEntries(['projects', 'documents', 'figures', 'tables', 'references', 'terms', 'experiments', 'tasks', 'submissions', 'reviewComments', 'venues', 'fileAssets'].map((key) => [key, payload[key]]));
      const existing = useProjectStore.getState().projects.length;
      if (existing > 0 && !window.confirm(locale === 'zh' ? '导入将替换当前项目状态，是否继续？' : 'Import will replace current project state. Continue?')) return;
      importBackup(projectPayload);
      if (Array.isArray(payload.writingArchitecture)) localStorage.setItem('eastex.writing-architecture.v1', JSON.stringify(payload.writingArchitecture));
      toastSuccess(locale === 'zh' ? '备份已导入' : 'Backup imported', locale === 'zh' ? '项目状态和写作架构记录已恢复到本地' : 'Project state and writing records were restored locally');
    } catch (error) {
      toastError(locale === 'zh' ? '导入失败' : 'Import failed', error instanceof Error ? error.message : String(error));
    }
  };

  const handleResetDefaults = () => {
    resetSettings();
    const localeNow = useAppStore.getState().settings.locale;
    toastSuccess(
      translate(localeNow, 'settings.storage.resetDefaultsToast'),
      translate(localeNow, 'settings.storage.resetDefaultsToastDesc'),
    );
  };

  const handleConfirmReset = async () => {
    setResetOpen(false);
    try {
      await resetProjectFilesForDemo();
    } catch {
      /* filesystem cleanup is best-effort before the store reset */
    }
    resetDemo();
    resetAppState();
    useAiStore.getState().reset();
    const localeNow = useAppStore.getState().settings.locale;
    toastSuccess(
      translate(localeNow, 'settings.storage.resetDemoToast'),
      translate(localeNow, 'settings.storage.resetDemoToastDesc'),
    );
  };

  const usageTone = usage.pct > 80 ? 'danger' : usage.pct > 60 ? 'warn' : 'accent';

  return (
    <SettingsSection
      id="storage"
      icon={HardDrive}
      title={t('settings.nav.storage')}
      description={t('settings.storage.desc')}
    >
      <Callout
        tone="info"
        icon={HardDrive}
        title={t('settings.storage.calloutTitle')}
        testId="settings-storage-callout"
      >
        {t('settings.storage.calloutDesc')}
      </Callout>

      {/* Persistence & backup preferences */}
      <SettingsCard>
        <SettingRow
          label={t('settings.storage.locationLabel')}
          description={t('settings.storage.locationDesc')}
          htmlFor="setting-storage-location"
          badge={
            <Badge variant={storage.location === 'local' ? 'ok' : 'warn'} size="xs" dot>
              {storage.location === 'local'
                ? t('settings.storage.activeBadge')
                : t('settings.storage.reservedBadge')}
            </Badge>
          }
        >
          <select
            id="setting-storage-location"
            data-testid="settings-storage-location"
            className="select-base w-[230px] max-w-full"
            value={storage.location}
            onChange={(event) =>
              updateSettings({ storage: { location: event.target.value as StorageLocation } })
            }
          >
            <option value="local">{t('settings.storage.locationLocal')}</option>
            <option value="indexeddb">{t('settings.storage.locationIndexeddb')}</option>
            <option value="custom">{t('settings.storage.locationCustom')}</option>
          </select>
        </SettingRow>

        <p className="flex items-start gap-1.5 px-4 py-2.5 text-[10.5px] leading-relaxed text-muted">
          <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          {t('settings.storage.locationHonest')}
        </p>

        <SettingRow
          label={t('settings.storage.pathLabel')}
          description={t('settings.storage.pathDesc')}
          htmlFor="setting-storage-path"
        >
          <input
            id="setting-storage-path"
            data-testid="settings-storage-path"
            className="input-base mono w-[230px] max-w-full"
            value={storage.path}
            onChange={(event) => updateSettings({ storage: { path: event.target.value } })}
            placeholder={t('settings.storage.pathPlaceholder')}
            spellCheck={false}
            autoComplete="off"
          />
        </SettingRow>

        <SettingsSwitch
          testId="settings-storage-auto-backup"
          checked={storage.autoBackup}
          onChange={(checked) => updateSettings({ storage: { autoBackup: checked } })}
          label={t('settings.storage.autoBackup')}
          description={t('settings.storage.autoBackupDesc')}
        />

        <SettingRow
          label={t('settings.storage.intervalLabel')}
          description={t('settings.storage.intervalDesc')}
        >
          <OptionPills
            ariaLabel={t('settings.storage.intervalLabel')}
            testId="settings-storage-backup-interval"
            value={storage.backupInterval}
            onChange={(value) =>
              updateSettings({ storage: { backupInterval: value as BackupInterval } })
            }
            options={[
              { value: 'daily', label: t('settings.storage.daily'), testId: 'settings-storage-interval-daily' },
              { value: 'weekly', label: t('settings.storage.weekly'), testId: 'settings-storage-interval-weekly' },
              { value: 'manual', label: t('settings.storage.manual'), testId: 'settings-storage-interval-manual' },
            ]}
          />
        </SettingRow>

        <SettingRow
          label={t('settings.storage.lastBackup')}
          description={t('settings.storage.backupNowToastDesc')}
        >
          <span className="inline-flex items-center gap-1.5">
            <Badge variant="neutral" size="xs" dot>
              {t('settings.storage.backupBadge')}
            </Badge>
            <span
              data-testid="settings-last-backup"
              className="mono text-[11px] tabular-nums text-ink-2"
            >
              {lastBackupText}
            </span>
          </span>
          <span className="text-[11px] text-muted">{locale === 'zh' ? '历史标记，不代表文件已保存' : 'Historical marker; no file is guaranteed'}</span>
        </SettingRow>
      </SettingsCard>

      {/* Export */}
      <SettingsCard>
        <input ref={importInputRef} type="file" accept="application/json,.json" className="hidden" onChange={(event) => void handleImport(event)} />
        <SettingRow label={locale === 'zh' ? '导入 JSON 备份' : 'Import JSON backup'} description={locale === 'zh' ? '恢复项目状态和写作架构记录；当前项目存在时会先要求确认替换。' : 'Restore project state and writing records; confirmation is required when projects already exist.'}>
          <Button size="sm" variant="secondary" onClick={() => importInputRef.current?.click()}>{locale === 'zh' ? '选择备份文件' : 'Choose backup file'}</Button>
        </SettingRow>
      </SettingsCard>

      <SettingsCard>
        <SettingRow
          label={t('settings.storage.exportTitle')}
          description={t('settings.storage.exportDesc')}
        >
          <Button
            data-testid="settings-export-backup"
            size="sm"
            variant="secondary"
            icon={FileDown}
            onClick={handleExport}
          >
            {t('settings.storage.export')}
          </Button>
        </SettingRow>
        <p className="flex items-start gap-1.5 px-4 py-2.5 text-[10.5px] leading-relaxed text-faint">
          <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          <span>
            {t('settings.storage.exportNote')}{' '}
            <span className="mono text-muted">
              {t('settings.storage.exportFileHint', { file: exportFile })}
            </span>
          </span>
        </p>
      </SettingsCard>

      {/* Local storage usage */}
      <div data-testid="settings-storage-usage" className="panel-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <HardDrive className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('settings.storage.usageTitle')}
            </h3>
            <p className="mt-0.5 max-w-[62ch] text-[11px] leading-relaxed text-muted">
              {t('settings.storage.usageDesc')}
            </p>
          </div>
          <Badge variant="neutral" size="xs" dot>
            {t('settings.storage.usageLive')}
          </Badge>
        </div>

        {usage.available ? (
          <>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="mono text-ink-2">
                {t('settings.storage.usageTotal', {
                  used: formatBytes(usage.totalBytes),
                  quota: formatBytes(usage.quotaBytes),
                  pct: String(usage.pct),
                })}
              </span>
              <span className="mono text-[10px] text-faint">LocalStorage · eastex.*</span>
            </div>
            <ProgressBar
              value={usage.pct}
              tone={usageTone}
              size="sm"
              label={t('settings.storage.usageAria')}
              className="mt-2"
            />
            <ul className="mt-3 grid grid-cols-1 gap-x-5 gap-y-1.5 sm:grid-cols-2">
              {usage.entries.map((entry) => (
                <li
                  key={entry.key}
                  className="flex items-center justify-between gap-2 text-[10.5px]"
                >
                  <span className="min-w-0 truncate text-muted">
                    {t(entry.labelKey)}
                    {!entry.persisted ? (
                      <span className="ml-1.5 rounded-sm border border-warn/25 bg-warn-soft px-1 py-px text-[9px] font-medium text-warn">
                        {t('settings.storage.usagePending')}
                      </span>
                    ) : null}
                  </span>
                  <span className="mono shrink-0 tabular-nums text-ink-2">
                    {formatBytes(entry.bytes)}
                  </span>
                </li>
              ))}
            </ul>
            {usage.anyPending ? (
              <p className="mt-2.5 flex items-start gap-1.5 text-[10px] leading-relaxed text-warn">
                <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
                {t('settings.storage.usageMemoryNote')}
              </p>
            ) : null}
            <p className="mt-2.5 border-t border-line pt-2 text-[10px] leading-relaxed text-faint">
              {t('settings.storage.dataNote')}
            </p>
          </>
        ) : (
          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-warn">
            <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
            {t('settings.storage.usageUnavailable')}
          </p>
        )}
      </div>

      {/* Reset & restore */}
      <SettingsCard>
        <SettingRow
          label={t('settings.storage.resetTitle')}
          description={t('settings.storage.resetDesc')}
        />
        <SettingRow
          label={t('settings.storage.resetDemo')}
          description={t('settings.storage.resetDemoDesc')}
        >
          <Button
            data-testid="settings-reset-demo"
            size="sm"
            variant="danger"
            icon={RotateCcw}
            onClick={openReset}
          >
            {t('settings.storage.resetDemo')}
          </Button>
        </SettingRow>
        <SettingRow
          label={t('settings.storage.resetDefaults')}
          description={t('settings.storage.resetDefaultsNote')}
        >
          <Button
            data-testid="settings-reset-defaults"
            size="sm"
            variant="secondary"
            icon={RefreshCw}
            onClick={handleResetDefaults}
          >
            {t('settings.storage.resetDefaults')}
          </Button>
        </SettingRow>
      </SettingsCard>

      <Modal
        open={resetOpen}
        onClose={closeReset}
        size="sm"
        title={t('settings.storage.resetDemoTitle')}
        icon={<AlertTriangle className="h-4 w-4 text-danger" aria-hidden="true" />}
        footer={
          <>
            <Button variant="ghost" size="sm" data-testid="settings-reset-demo-cancel" onClick={closeReset}>
              {t('settings.storage.resetDemoCancel')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              icon={RotateCcw}
              data-testid="settings-reset-demo-confirm"
              onClick={handleConfirmReset}
            >
              {t('settings.storage.resetDemoConfirm')}
            </Button>
          </>
        }
      >
        <div className="space-y-2.5 text-[12px] leading-relaxed text-ink-2">
          <p>{t('settings.storage.resetDemoBody')}</p>
          <ul className="list-disc space-y-1 pl-5 text-[11.5px] text-muted marker:text-danger">
            <li>{t('settings.storage.resetDemoBullet1')}</li>
            <li>{t('settings.storage.resetDemoBullet2')}</li>
            <li>{t('settings.storage.resetDemoBullet3')}</li>
          </ul>
          <p className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger">
            {t('settings.storage.resetDemoIrreversible')}
          </p>
        </div>
      </Modal>
    </SettingsSection>
  );
}
