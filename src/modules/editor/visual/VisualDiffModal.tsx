import { useEffect, useMemo, useState } from 'react';
import { FileCode2, GitCompare, Info } from 'lucide-react';
import type { SourcePatch } from '@shared/visualContracts';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { buildSourceDiffs, parseUnifiedDiff } from '@/lib/visual/diff';
import { safeTestId } from '@/lib/visual/intent';

export interface VisualDiffModalProps {
  open: boolean;
  onClose: () => void;
  baseFiles: { path: string; content: string }[];
  patches: SourcePatch[];
  summary?: string | null;
}

/**
 * Read-only unified diff preview for candidate patches. Nothing is written to
 * source until "apply"; the diff is computed client-side with jsdiff over the
 * same in-memory patch rules the server uses.
 */
export function VisualDiffModal({ open, onClose, baseFiles, patches, summary }: VisualDiffModalProps) {
  const { t } = useI18n();
  const [activeFile, setActiveFile] = useState<string>('');
  const built = useMemo(() => {
    if (!open) return { files: [], additions: 0, deletions: 0, error: '', summary: '' };
    try {
      const result = buildSourceDiffs(baseFiles, patches);
      return { ...result, error: '' };
    } catch (error) {
      return {
        files: [],
        additions: 0,
        deletions: 0,
        error: error instanceof Error ? error.message : String(error),
        summary: '',
      };
    }
  }, [baseFiles, open, patches]);

  useEffect(() => {
    if (!open) return;
    if (built.files.length === 0) {
      setActiveFile('');
      return;
    }
    setActiveFile((current) => (built.files.some((file) => file.file === current) ? current : built.files[0].file));
  }, [built.files, open]);

  const current = built.files.find((file) => file.file === activeFile) ?? built.files[0] ?? null;
  const parsed = useMemo(() => (current ? parseUnifiedDiff(current.diff) : []), [current]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={
        <span className="inline-flex items-center gap-2">
          <GitCompare className="h-4 w-4 text-accent" aria-hidden="true" />
          {t('visual.diff.title')}
        </span>
      }
      description={t('visual.diff.desc')}
      footer={
        <>
          <span className="mr-auto hidden text-[10.5px] text-muted sm:inline">{t('visual.diff.footerHint')}</span>
          <Button size="sm" variant="secondary" data-testid="layout-diff-close" onClick={onClose}>
            {t('visual.diff.close')}
          </Button>
        </>
      }
    >
      <div data-testid="layout-diff-modal" className="vis-diff">
        {built.error ? (
          <div className="vis-notice is-danger" data-testid="layout-diff-error" role="alert">
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            <div>
              <strong>{t('visual.diff.errorTitle')}</strong>
              <div className="mt-0.5">{built.error}</div>
            </div>
          </div>
        ) : built.files.length === 0 ? (
          <div className="vis-diff-empty" data-testid="layout-diff-empty">{t('visual.diff.empty')}</div>
        ) : (
          <>
            <div className="vis-diff-summary">
              <Info className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{summary || t('visual.diff.summaryFiles', { files: built.files.length })}</span>
              <span className="vis-diff-stats" data-testid="layout-diff-stats">
                {t('visual.diff.stats', { add: built.additions, del: built.deletions })}
              </span>
            </div>
            <div className="vis-diff-files" role="tablist" aria-label={t('visual.diff.files')}>
              {built.files.map((file) => (
                <button
                  key={file.file}
                  type="button"
                  role="tab"
                  aria-selected={current?.file === file.file}
                  className={cn('vis-diff-file-tab', current?.file === file.file && 'is-active')}
                  data-testid={'layout-diff-file-' + safeTestId(file.file)}
                  onClick={() => setActiveFile(file.file)}
                >
                  <FileCode2 className="h-3 w-3" aria-hidden="true" />
                  <span>{file.file}</span>
                  <span className="vis-diff-tab-stats">+{file.additions} / -{file.deletions}</span>
                </button>
              ))}
            </div>
            <div
              className="vis-diff-content"
              data-testid="layout-diff-content"
              role="tabpanel"
              aria-label={current?.file ?? ''}
              tabIndex={0}
            >
              {parsed.map((line, index) => {
                const sign =
                  line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'hunk' ? '@' : line.kind === 'header' ? '#' : ' ';
                const body = line.kind === 'add' || line.kind === 'del' || line.kind === 'hunk' || line.kind === 'header'
                  ? line.text.slice(1)
                  : line.text;
                return (
                  <div key={index} className={cn('vis-diff-line', 'is-' + line.kind)}>
                    <span className="vis-diff-sign" aria-hidden="true">{sign}</span>
                    <span>{body}</span>
                  </div>
                );
              })}
            </div>
            <details className="vis-diff-patches" data-testid="layout-diff-patches">
              <summary className="vis-hint">{t('visual.diff.patchList', { n: patches.length })}</summary>
              <div className="mt-1.5 flex flex-col gap-1">
                {patches.map((patch, index) => (
                  <div key={index} className="vis-diff-patch-item">
                    <code>{patch.file}</code>
                    <span>[{patch.start}, {patch.end})</span>
                    <span className="vis-patch-reason">{patch.reason}</span>
                  </div>
                ))}
              </div>
            </details>
          </>
        )}
      </div>
    </Modal>
  );
}
