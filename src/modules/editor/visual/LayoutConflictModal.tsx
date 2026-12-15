import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react';
import type { PatchConflictDetail } from '@shared/visualContracts';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';

export interface LayoutConflictModalProps {
  open: boolean;
  title: string;
  message: string;
  conflicts?: PatchConflictDetail[];
  baseFingerprint?: string | null;
  currentFingerprint?: string | null;
  busy?: boolean;
  onDismiss: () => void;
}

/**
 * Conflict notice for stale bases, patch overlaps and undo/redo conflicts.
 * Dismissing only refreshes local state from disk — it never overwrites user
 * edits or retries a rejected write.
 */
export function LayoutConflictModal({
  open,
  title,
  message,
  conflicts,
  baseFingerprint,
  currentFingerprint,
  busy,
  onDismiss,
}: LayoutConflictModalProps) {
  const { t } = useI18n();
  const showFingerprints = Boolean(baseFingerprint || currentFingerprint);
  return (
    <Modal
      open={open}
      onClose={onDismiss}
      size="md"
      title={
        <span className="inline-flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-warn" aria-hidden="true" />
          {title}
        </span>
      }
      footer={
        <Button
          size="sm"
          variant="primary"
          icon={RefreshCw}
          loading={busy}
          disabled={busy}
          data-testid="layout-conflict-dismiss"
          onClick={onDismiss}
        >
          {t('visual.conflict.dismiss')}
        </Button>
      }
    >
      <div data-testid="layout-conflict-modal" className="vis-conflict" role="alert">
        <div className="vis-notice is-warn">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          <div data-testid="layout-conflict-message">{message}</div>
        </div>
        {conflicts && conflicts.length > 0 ? (
          <div data-testid="layout-conflict-details">
            <div className="vis-subsection-title">{t('visual.conflict.details')}</div>
            <ul className="vis-conflict-list">
              {conflicts.map((conflict, index) => (
                <li key={index}>
                  {conflict.file || conflict.path ? <code className="vis-mono">{conflict.file || conflict.path}: </code> : null}
                  {conflict.message}
                  <span className="text-muted"> ({conflict.reason})</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {showFingerprints ? (
          <div className="vis-conflict-fp" data-testid="layout-conflict-fingerprints">
            {baseFingerprint ? <div>base: {baseFingerprint}</div> : null}
            {currentFingerprint ? <div>current: {currentFingerprint}</div> : null}
          </div>
        ) : null}
        <p className="vis-hint">{t('visual.conflict.preserveHint')}</p>
      </div>
    </Modal>
  );
}
